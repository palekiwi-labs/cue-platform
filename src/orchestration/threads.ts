import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import type { Orchestration } from "./infra"
import { endTurn } from "./hook"
import { assertTimeout, DEFAULT_TIMEOUT_SEC, newId, startTurn, threadDir, type LaunchConfig, type LaunchUnit } from "./launch"
import { createRecord, listRecords, mutateRecord, readRecord } from "./records"
import type { ThreadRecord, TurnEndedEvent } from "./schema"

export type UnitExists = (unit: string) => boolean

/** True unless systemd reports the unit unknown; an unreadable state counts as present. */
export const unitExists: UnitExists = (unit) => {
  let out: string
  try {
    out = execFileSync("systemctl", ["--user", "show", "--property=LoadState", "--value", unit], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    }).trim()
  } catch {
    return true
  }
  return out !== "not-found"
}

export const LAUNCH_GRACE_MS = 30_000

export type StopUnit = (unit: string) => void

export const stopUnit: StopUnit = (unit) => {
  execFileSync("systemctl", ["--user", "stop", "--no-block", unit], { stdio: ["ignore", "ignore", "pipe"] })
}

export interface ThreadReadOps {
  orch: Pick<Orchestration, "kv" | "js">
  unitExists?: UnitExists
  stopUnit?: StopUnit
  now?: () => number
}

export interface ThreadOps extends ThreadReadOps {
  config: LaunchConfig
  launchUnit?: LaunchUnit
}

/**
 * Ends a running turn whose unit is gone without its hook having run, as
 * outcome `vanished`. Returns the event it published, or null.
 */
export async function endIfVanished(ops: ThreadReadOps, record: ThreadRecord): Promise<TurnEndedEvent | null> {
  if (record.state !== "running" || !record.run) return null
  const now = (ops.now ?? Date.now)()
  // A turn is claimed before its unit is started; give systemd-run time to create it.
  if (now - record.run.startedAt < LAUNCH_GRACE_MS) return null
  if ((ops.unitExists ?? unitExists)(record.run.unit)) return null
  const unit = record.run.unit
  return endTurn(ops.orch.kv, ops.orch.js, record.id, record.run.runId, {
    derive: () => ({ outcome: "vanished", note: `unit ${unit} is gone and its hook did not end the turn` }),
    evidence: null,
    now,
    // Few attempts: a failed publish leaves the record running for the next lazy check.
    publishAttempts: 2,
  })
}

export async function createThread(
  ops: ThreadOps,
  params: { role: string; cwd: string; title: string; prompt: string; timeoutSec?: number },
): Promise<{ record: ThreadRecord; runId: string }> {
  const now = (ops.now ?? Date.now)()
  assertTimeout(params.timeoutSec ?? DEFAULT_TIMEOUT_SEC)
  const id = newId()
  mkdirSync(threadDir(ops.config.root, id), { recursive: true })
  await createRecord(ops.orch.kv, {
    v: 1,
    id,
    role: params.role,
    cwd: params.cwd,
    title: params.title,
    state: "idle",
    turns: 0,
    createdAt: now,
    updatedAt: now,
  })
  try {
    return await startTurn(ops.orch.kv, ops.config, id, params.prompt, {
      timeoutSec: params.timeoutSec,
      now: ops.now,
      launchUnit: ops.launchUnit,
    })
  } catch (error) {
    await ops.orch.kv.purge(id).catch(() => undefined)
    rmSync(threadDir(ops.config.root, id), { recursive: true, force: true })
    throw error
  }
}

export async function sendTurn(
  ops: ThreadOps,
  threadId: string,
  prompt: string,
  timeoutSec?: number,
): Promise<{ record: ThreadRecord; runId: string }> {
  const current = await readRecord(ops.orch.kv, threadId)
  if (current) await endIfVanished(ops, current.record)
  return startTurn(ops.orch.kv, ops.config, threadId, prompt, { timeoutSec, now: ops.now, launchUnit: ops.launchUnit })
}

export async function cancelTurn(ops: ThreadReadOps, threadId: string): Promise<string> {
  const now = (ops.now ?? Date.now)()
  const marked = await mutateRecord(ops.orch.kv, threadId, (record) =>
    record.state === "running" && record.run && !record.run.cancelRequested
      ? { ...record, updatedAt: now, run: { ...record.run, cancelRequested: true } }
      : null,
  )
  if (!marked) throw new Error(`thread ${threadId} not found`)
  const run = marked.record.run
  if (marked.record.state !== "running" || !run) return `thread ${threadId} is idle; nothing to cancel`
  if (await endIfVanished(ops, marked.record)) return `thread ${threadId}: unit was already gone`
  ;(ops.stopUnit ?? stopUnit)(run.unit)
  return `thread ${threadId}: stopping ${run.unit}; the turn-ended event will follow`
}

export async function listThreads(ops: ThreadReadOps, role?: string): Promise<ThreadRecord[]> {
  const records = await listRecords(ops.orch.kv, role)
  let changed = false
  for (const record of records) if (await endIfVanished(ops, record)) changed = true
  return changed ? listRecords(ops.orch.kv, role) : records
}
