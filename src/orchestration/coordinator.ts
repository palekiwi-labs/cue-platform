import { AckPolicy, DeliverPolicy, JetStreamApiCodes, JetStreamApiError, jetstreamManager, type JsMsg } from "@nats-io/jetstream"
import { nanos } from "@nats-io/transport-node"
import type { Orchestration } from "./infra"
import { consumerName, roleSubjects, TURN_STREAM, type ThreadRecord, type TurnEndedEvent } from "./schema"

export const ACK_WAIT_MS = 30_000
export const REDELIVER_DELAY_MS = 5_000
const MAX_BATCH_DELAY_FACTOR = 4

export async function ensureRoleConsumer(orch: Pick<Orchestration, "nc" | "settings">, role: string): Promise<void> {
  const jsm = await jetstreamManager(orch.nc, orch.settings.domain ? { domain: orch.settings.domain } : {})
  const name = consumerName(role)
  try {
    await jsm.consumers.info(TURN_STREAM, name)
    return
  } catch (error) {
    if (!(error instanceof JetStreamApiError) || error.code !== JetStreamApiCodes.ConsumerNotFound) throw error
  }
  await jsm.consumers.add(TURN_STREAM, {
    durable_name: name,
    filter_subject: roleSubjects(role),
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.New,
    ack_wait: nanos(ACK_WAIT_MS),
    // No delivery limit: an event stays queued until a coordinator acks it.
    max_deliver: -1,
  })
}

export type Deliver = (events: TurnEndedEvent[]) => Promise<void> | void

/**
 * Follows the role's durable consumer. Events arriving within the debounce
 * window are delivered together; a batch waits at most
 * MAX_BATCH_DELAY_FACTOR windows. Their messages are acked once
 * delivery returns. Messages whose delivery failed, or that were still pending at
 * stop, are nak'ed so a successor receives them.
 */
export class RoleFollower {
  private stopped = false
  private pending: JsMsg[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private firstPendingAt: number | undefined
  private flushing: Promise<void> = Promise.resolve()
  private loop: Promise<void> | undefined
  private delivered = new Set<string>()
  private batch: { stop(): void } | undefined

  constructor(
    private readonly orch: Pick<Orchestration, "nc" | "js" | "settings">,
    readonly role: string,
    private readonly deliver: Deliver,
    // Long enough to gather threads ending in the same few seconds into one coordinator turn.
    private readonly debounceMs = 1_500,
  ) {}

  async start(): Promise<void> {
    await ensureRoleConsumer(this.orch, this.role)
    const consumer = await this.orch.js.consumers.get(TURN_STREAM, consumerName(this.role))
    this.loop = (async () => {
      while (!this.stopped) {
        try {
          const batch = await consumer.fetch({ max_messages: 64, expires: 2_000 })
          this.batch = batch
          if (this.stopped) batch.stop()
          for await (const msg of batch) this.receive(msg)
        } catch {
          if (this.stopped) return
          await new Promise((resolve) => setTimeout(resolve, 2_000))
        } finally {
          this.batch = undefined
        }
      }
    })()
  }

  private receive(msg: JsMsg): void {
    if (this.stopped) {
      msg.nak()
      return
    }
    this.pending.push(msg)
    const now = Date.now()
    this.firstPendingAt ??= now
    if (this.timer) clearTimeout(this.timer)
    const wait = Math.max(0, Math.min(this.debounceMs, this.firstPendingAt + MAX_BATCH_DELAY_FACTOR * this.debounceMs - now))
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.firstPendingAt = undefined
      this.flushing = this.flushing.then(() => this.flush())
    }, wait)
  }

  private async flush(): Promise<void> {
    const msgs = this.pending
    this.pending = []
    if (msgs.length === 0 || this.stopped) return
    const events: TurnEndedEvent[] = []
    for (const msg of msgs) {
      let event: TurnEndedEvent
      try {
        event = msg.json<TurnEndedEvent>()
      } catch {
        msg.term()
        continue
      }
      if (this.delivered.has(event.runId)) continue
      events.push(event)
    }
    if (events.length > 0) {
      try {
        await this.deliver(events)
      } catch {
        for (const msg of msgs) msg.nak(REDELIVER_DELAY_MS)
        return
      }
      for (const event of events) this.delivered.add(event.runId)
    }
    for (const msg of msgs) msg.ack()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.batch?.stop()
    for (const msg of this.pending) msg.nak()
    this.pending = []
    await this.flushing
    await this.loop
  }
}

export function formatEvents(events: TurnEndedEvent[], titles: Map<string, string> = new Map()): string {
  const lines = [`Thread turns ended (${events.length}):`]
  for (const e of events) {
    const title = titles.get(e.threadId)
    lines.push(`- ${e.threadId}${title ? ` (${title})` : ""}: ${e.outcome}${e.note ? `: ${e.note}` : ""}`)
  }
  lines.push("", "React with thread_send, thread_cancel or thread_list.")
  return lines.join("\n")
}

export function formatSummary(records: ThreadRecord[], now = Date.now()): string | undefined {
  const active = records.filter((r) => r.state !== "idle")
  if (active.length === 0) return undefined
  const lines = [`Threads of this coordinator still running (${active.length}):`]
  for (const r of active) {
    const mins = r.run ? Math.round((now - r.run.startedAt) / 60_000) : 0
    // turns counts finished turns; the running one is the next.
    lines.push(`- ${r.id} (${r.title}): running ${mins} min, turn ${r.turns + 1}`)
  }
  return lines.join("\n")
}
