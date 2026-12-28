import { AckPolicy, DeliverPolicy, JetStreamApiCodes, JetStreamApiError, jetstreamManager, type Consumer, type JsMsg } from "@nats-io/jetstream"
import { nanos } from "@nats-io/transport-node"
import type { Orchestration } from "./infra"
import { sessionConsumerName, taskFilter, TURN_STREAM, type ThreadRecord, type TurnEndedEvent } from "./schema"

export const ACK_WAIT_MS = 30_000
export const REDELIVER_DELAY_MS = 5_000
const MAX_BATCH_DELAY_FACTOR = 4

// Matches the stream's max_age: a session resumed within it still receives what queued meanwhile.
const CONSUMER_INACTIVE_MS = 30 * 24 * 60 * 60 * 1_000

type Orch = Pick<Orchestration, "nc" | "js" | "settings">

function manager(orch: Orch) {
  return jetstreamManager(orch.nc, orch.settings.domain ? { domain: orch.settings.domain } : {})
}

function isNotFound(error: unknown): boolean {
  return error instanceof JetStreamApiError && error.code === JetStreamApiCodes.ConsumerNotFound
}

function filtersOf(config: { filter_subjects?: string[]; filter_subject?: string }): string[] {
  // The server reports a consumer with a single filter under filter_subject.
  return config.filter_subjects ?? (config.filter_subject ? [config.filter_subject] : [])
}

/**
 * Consumer metadata key holding the stream sequence at which a filter was
 * added: a widened filter does not move the consumer's position, so older
 * events of that task would otherwise be delivered.
 */
function sinceKey(filter: string): string {
  return `since:${filter}`
}

async function sessionConsumer(orch: Orch, sessionId: string) {
  try {
    return await (await manager(orch)).consumers.info(TURN_STREAM, sessionConsumerName(sessionId))
  } catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

/** Filters of the session's consumer, or null when it has none. */
export async function sessionFilters(orch: Orch, sessionId: string): Promise<string[] | null> {
  const info = await sessionConsumer(orch, sessionId)
  return info ? filtersOf(info.config) : null
}

/**
 * Adds the task's filter to the session's consumer, creating the consumer
 * on its first subscription. Returns false when it was already subscribed.
 */
export async function subscribeTask(orch: Orch, sessionId: string, task: string, attempts = 3): Promise<boolean> {
  const jsm = await manager(orch)
  const name = sessionConsumerName(sessionId)
  const filter = taskFilter(task)
  const info = await sessionConsumer(orch, sessionId)
  const filters = info ? filtersOf(info.config) : null
  if (filters?.includes(filter)) return false
  const since = String((await jsm.streams.info(TURN_STREAM)).state.last_seq)
  if (!info || filters === null) {
    try {
      await jsm.consumers.add(TURN_STREAM, {
        durable_name: name,
        filter_subjects: [filter],
        ack_policy: AckPolicy.Explicit,
        deliver_policy: DeliverPolicy.New,
        ack_wait: nanos(ACK_WAIT_MS),
        // No delivery limit: an event stays queued until the session acks it.
        max_deliver: -1,
        inactive_threshold: nanos(CONSUMER_INACTIVE_MS),
        metadata: { [sinceKey(filter)]: since },
      })
    } catch (error) {
      // Another process created the consumer first; add the filter to it instead.
      if (attempts <= 1) throw error
      return subscribeTask(orch, sessionId, task, attempts - 1)
    }
  } else {
    await jsm.consumers.update(TURN_STREAM, name, {
      filter_subjects: [...filters, filter],
      metadata: { ...info.config.metadata, [sinceKey(filter)]: since },
    })
  }
  return true
}

/**
 * Removes the task's filter. The consumer is deleted with its last filter,
 * since a consumer without filters would receive every thread's events.
 * Returns the filters left, or null when the consumer is gone.
 */
export async function unsubscribeTask(orch: Orch, sessionId: string, task: string): Promise<string[] | null> {
  const jsm = await manager(orch)
  const name = sessionConsumerName(sessionId)
  const info = await sessionConsumer(orch, sessionId)
  if (!info) return null
  const filters = filtersOf(info.config)
  const rest = filters.filter((f) => f !== taskFilter(task))
  if (rest.length === filters.length) return rest
  if (rest.length === 0) {
    await jsm.consumers.delete(TURN_STREAM, name)
    return null
  }
  const metadata = { ...info.config.metadata }
  delete metadata[sinceKey(taskFilter(task))]
  await jsm.consumers.update(TURN_STREAM, name, { filter_subjects: rest, metadata })
  return rest
}

export type Deliver = (events: TurnEndedEvent[]) => Promise<void> | void

/**
 * Follows the session's durable consumer. Events arriving within the debounce
 * window are delivered together; a batch waits at most
 * MAX_BATCH_DELAY_FACTOR windows. Their messages are acked once
 * delivery returns. Messages whose delivery failed, or that were still pending at
 * stop, are nak'ed so a successor receives them.
 */
export class SessionFollower {
  private stopped = false
  private pending: JsMsg[] = []
  private timer: ReturnType<typeof setTimeout> | undefined
  private firstPendingAt: number | undefined
  private flushing: Promise<void> = Promise.resolve()
  private loop: Promise<void> | undefined
  private delivered = new Set<string>()
  private consumer: Consumer | undefined
  private batch: { stop(): void } | undefined

  constructor(
    private readonly orch: Pick<Orchestration, "nc" | "js" | "settings">,
    readonly sessionId: string,
    private readonly deliver: Deliver,
    // Long enough to gather threads ending in the same few seconds into one coordinator turn.
    private readonly debounceMs = 1_500,
  ) {}

  /**
   * Acks and drops messages from before their task's subscription. The
   * metadata is read on every flush, since a task may have been subscribed
   * again with a later sequence while this follower runs.
   */
  private async dropOlder(msgs: JsMsg[]): Promise<JsMsg[]> {
    const metadata = this.consumer ? ((await this.consumer.info()).config.metadata ?? {}) : {}
    // A subject is <task prefix>.<event>; its task filter is <task prefix>.*.
    const keyOf = (msg: JsMsg) => sinceKey(`${msg.subject.slice(0, msg.subject.lastIndexOf("."))}.*`)
    return msgs.filter((msg) => {
      const since = metadata[keyOf(msg)]
      if (since === undefined || msg.seq > Number(since)) return true
      msg.ack()
      return false
    })
  }

  async start(): Promise<void> {
    const consumer = await this.orch.js.consumers.get(TURN_STREAM, sessionConsumerName(this.sessionId))
    this.consumer = consumer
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

  /** Marks a run as seen, so a catch-up already shown is not delivered again. */
  markDelivered(runId: string): void {
    this.delivered.add(runId)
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
    const taken = this.pending
    this.pending = []
    if (taken.length === 0 || this.stopped) return
    let msgs: JsMsg[]
    try {
      msgs = await this.dropOlder(taken)
    } catch {
      for (const msg of taken) msg.nak(REDELIVER_DELAY_MS)
      return
    }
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

export function formatEvents(events: TurnEndedEvent[]): string {
  const lines = [`Thread turns ended (${events.length}):`]
  for (const e of events) {
    lines.push(`- ${e.threadId} (${e.task}): ${e.outcome}${e.note ? `: ${e.note}` : ""}`)
    for (const q of e.report?.questions ?? []) lines.push(`  question: ${q}`)
    for (const b of e.report?.blockers ?? []) lines.push(`  blocker: ${b}`)
    if (e.facts) {
      const { head, commits, dirty, artifacts } = e.facts
      lines.push(`  head: ${head ?? "?"}${dirty ? " (uncommitted changes)" : ""}, ${commits.length} new commit(s)`)
      for (const c of commits) lines.push(`    ${c}`)
      for (const a of artifacts) lines.push(`  artifact: ${a}`)
    }
  }
  lines.push("", "React with thread_send, thread_cancel or thread_list.")
  return lines.join("\n")
}

export function formatSummary(records: ThreadRecord[], now = Date.now()): string | undefined {
  const active = records.filter((r) => r.state !== "idle")
  if (active.length === 0) return undefined
  const lines = [`Threads this session follows still running (${active.length}):`]
  for (const r of active) {
    const mins = r.run ? Math.round((now - r.run.startedAt) / 60_000) : 0
    // turns counts finished turns; the running one is the next.
    lines.push(`- ${r.id} (${r.task}): running ${mins} min, turn ${r.turns + 1}`)
  }
  return lines.join("\n")
}

/**
 * The follower of the current pi session. A session switch stops the old
 * follower; the new session is followed only once it has a consumer.
 */
export class SessionFollowController {
  private follower: SessionFollower | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly orch: () => Promise<Orch>,
    private readonly deliver: Deliver,
    private readonly debounceMs?: number,
  ) {}

  get current(): SessionFollower | undefined {
    return this.follower
  }

  private serial<T>(body: () => Promise<T>): Promise<T> {
    const next = this.queue.then(body, body)
    this.queue = next.catch(() => undefined)
    return next
  }

  private async stopFollower(): Promise<void> {
    await this.follower?.stop()
    this.follower = undefined
  }

  private async startFollower(sessionId: string): Promise<void> {
    if (this.follower?.sessionId === sessionId) return
    await this.stopFollower()
    const next = new SessionFollower(await this.orch(), sessionId, this.deliver, this.debounceMs)
    await next.start()
    this.follower = next
  }

  /** Follows `sessionId` if its consumer exists; returns its filters. */
  switchTo(sessionId: string): Promise<string[] | null> {
    return this.serial(async () => {
      if (this.follower && this.follower.sessionId !== sessionId) await this.stopFollower()
      const filters = await sessionFilters(await this.orch(), sessionId)
      if (filters === null) await this.stopFollower()
      else await this.startFollower(sessionId)
      return filters
    })
  }

  subscribe(sessionId: string, task: string): Promise<boolean> {
    return this.serial(async () => {
      const added = await subscribeTask(await this.orch(), sessionId, task)
      await this.startFollower(sessionId)
      return added
    })
  }

  unsubscribe(sessionId: string, task: string): Promise<string[] | null> {
    return this.serial(async () => {
      const rest = await unsubscribeTask(await this.orch(), sessionId, task)
      if (rest === null && this.follower?.sessionId === sessionId) await this.stopFollower()
      return rest
    })
  }

  stop(): Promise<void> {
    return this.serial(() => this.stopFollower())
  }
}
