import type { JetStreamClient } from "@nats-io/jetstream"
import type { KV } from "@nats-io/kv"
import { deriveOutcome, type ExitEvidence, type ReportRead } from "./outcome"
import type { TurnFacts, TurnReport } from "./report"
import { readRecord, ThreadConflict, writeRecord } from "./records"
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
      await js.publish(turnSubject(event.task), JSON.stringify(event), { msgID: event.runId, timeout: 3_000 })
      return
    } catch (error) {
      last = error
      if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }
  throw last
}

export interface EndTurnOptions {
  derive: (record: ThreadRecord) => { outcome: Outcome; note: string; report?: TurnReport }
  facts?: (record: ThreadRecord) => TurnFacts
  evidence: ExitEvidence | null
  now?: number
  publishAttempts?: number
  attempts?: number
}

/**
 * Ends turn `runId`: publishes one turn-ended event, then sets the record
 * back to idle by compare-and-set on the revision it was derived from.
 * Publishing first means a failed publish leaves the record running, so the
 * lazy check can end it later; a retry after a lost race republishes under
 * the same message id, which the stream drops as a duplicate. Does nothing
 * when the record no longer carries this run.
 */
export async function endTurn(
  kv: KV,
  js: JetStreamClient,
  threadId: string,
  runId: string,
  options: EndTurnOptions,
): Promise<TurnEndedEvent | null> {
  const now = options.now ?? Date.now()
  const attempts = options.attempts ?? 5
  let derived: { outcome: Outcome; note: string; report?: TurnReport } | undefined
  let facts: TurnFacts | undefined
  for (let i = 0; ; i++) {
    const current = await readRecord(kv, threadId)
    if (!current) return null
    const { record, revision } = current
    if (record.state !== "running" || record.run?.runId !== runId) return null
    // Computed once so that a retry after a lost race publishes the same outcome and facts.
    derived ??= options.derive(record)
    if (options.facts) facts ??= options.facts(record)
    const { outcome, note, report } = derived
    const event: TurnEndedEvent = {
      v: 1,
      type: "turn.ended",
      role: record.role,
      task: record.task,
      threadId,
      runId,
      session: record.session,
      outcome,
      note,
      endedAt: now,
      evidence: options.evidence,
      ...(report ? { report } : {}),
      ...(facts ? { facts } : {}),
    }
    await publishWithRetry(js, event, options.publishAttempts)
    try {
      await writeRecord(kv, {
        ...record,
        state: "idle",
        run: undefined,
        turns: record.turns + 1,
        updatedAt: now,
        last: {
          runId,
          session: record.session,
          outcome,
          note,
          endedAt: now,
          ...(report ? { report } : {}),
          ...(facts ? { facts } : {}),
        },
      }, revision)
      return event
    } catch (error) {
      if (!(error instanceof ThreadConflict) || i >= attempts - 1) throw error
    }
  }
}

export function hookDerive(evidence: ExitEvidence, report: ReportRead) {
  return (record: ThreadRecord) => deriveOutcome(evidence, report, record.run?.cancelRequested === true)
}
