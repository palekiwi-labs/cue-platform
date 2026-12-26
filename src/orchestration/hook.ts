import type { JetStreamClient } from "@nats-io/jetstream"
import type { KV } from "@nats-io/kv"
import { deriveOutcome, type ExitEvidence, type ReportRead } from "./outcome"
import { mutateRecord } from "./records"
import { turnSubject, type Outcome, type ThreadRecord, type TurnEndedEvent } from "./schema"

export function evidenceFromEnv(env: NodeJS.ProcessEnv): ExitEvidence {
  return { serviceResult: env.SERVICE_RESULT ?? "", exitCode: env.EXIT_CODE ?? "", exitStatus: env.EXIT_STATUS ?? "" }
}

export async function publishWithRetry(
  js: JetStreamClient,
  event: TurnEndedEvent,
  attempts = 5,
  delayMs = 1_000,
): Promise<void> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      await js.publish(turnSubject(event.role, event.threadId), JSON.stringify(event), { msgID: event.runId, timeout: 3_000 })
      return
    } catch (error) {
      last = error
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  throw last
}

/**
 * Ends turn `runId`: sets the record back to idle with the outcome and
 * publishes one turn-ended event. Does nothing when the record no longer
 * carries this run, so a turn is never ended twice.
 */
export async function endTurn(
  kv: KV,
  js: JetStreamClient,
  threadId: string,
  runId: string,
  derive: (record: ThreadRecord) => { outcome: Outcome; note: string },
  evidence: ExitEvidence | null,
  now = Date.now(),
  publishAttempts?: number,
): Promise<TurnEndedEvent | null> {
  let ended: TurnEndedEvent | null = null
  await mutateRecord(kv, threadId, (record) => {
    ended = null
    if (record.state !== "running" || record.run?.runId !== runId) return null
    const { outcome, note } = derive(record)
    ended = { v: 1, type: "turn.ended", role: record.role, threadId, runId, outcome, note, endedAt: now, evidence }
    return {
      ...record,
      state: "idle",
      run: undefined,
      turns: record.turns + 1,
      updatedAt: now,
      last: { runId, outcome, note, endedAt: now },
    }
  })
  if (ended) await publishWithRetry(js, ended, publishAttempts)
  return ended
}

export function hookDerive(evidence: ExitEvidence, report: ReportRead) {
  return (record: ThreadRecord) => deriveOutcome(evidence, report, record.run?.cancelRequested === true)
}
