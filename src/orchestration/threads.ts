import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import type { Orchestration } from "./infra"
import { endTurn } from "./hook"
import { assertTimeout, DEFAULT_TIMEOUT_SEC, startTurn, threadDir, type LaunchConfig, type LaunchUnit } from "./launch"
import { createRecord, listRecords, mutateRecord, readRecord, ThreadConflict } from "./records"
import { isTaskAddress, taskContext, threadIdFor, type ThreadRecord, type TurnEndedEvent } from "./schema"
import { resolveWorktree } from "./worktree"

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

export class TaskHasThread extends Error {}

export function taskPrompt(record: ThreadRecord, extra?: string): string {
  const lines = [
    `Your task is ${record.task}. Read it with \`cue render ${record.task}\` and work on it`,
    `in this worktree (branch ${record.branch}), passing --context ${taskContext(record.task)} on every cue command.`,
  ]
  return extra ? `${lines.join(" ")}\n\n${extra}` : lines.join(" ")
}

/**
 * Creates the thread of `task` in an existing worktree and runs its first
 * turn. The thread id derives from the task, so a task has one thread.
 */
export async function createThread(
  ops: ThreadOps,
  params: { role: string; task: string; worktree: string; prompt?: string; timeoutSec?: number },
): Promise<{ record: ThreadRecord; runId: string }> {
  const now = (ops.now ?? Date.now)()
  assertTimeout(params.timeoutSec ?? DEFAULT_TIMEOUT_SEC)
  if (!isTaskAddress(params.task)) throw new Error(`not a task address: ${params.task}`)
  const { path, branch } = resolveWorktree(params.worktree)
  const record: ThreadRecord = {
    v: 2,
    id: threadIdFor(params.task),
    role: params.role,
    task: params.task,
    cwd: path,
    branch,
    session: 1,
    state: "idle",
    turns: 0,
    createdAt: now,
    updatedAt: now,
  }
  try {
    await createRecord(ops.orch.kv, record)
  } catch (error) {
    if (!(error instanceof ThreadConflict)) throw error
    const existing = (await readRecord(ops.orch.kv, record.id))?.record
    if (!existing) throw error
    throw new TaskHasThread(
      `task ${params.task} already has thread ${record.id} ` +
        `(coordinator ${existing.role}, ${existing.state}, branch ${existing.branch}, ${existing.cwd}); use thread_send`,
    )
  }
  try {
    mkdirSync(threadDir(ops.config.root, record.id), { recursive: true })
    return await startTurn(ops.orch.kv, ops.config, record.id, taskPrompt(record, params.prompt), {
      timeoutSec: params.timeoutSec,
      now: ops.now,
      launchUnit: ops.launchUnit,
    })
  } catch (error) {
    await ops.orch.kv.purge(record.id).catch(() => undefined)
    rmSync(threadDir(ops.config.root, record.id), { recursive: true, force: true })
    throw error
  }
}

/**
 * Runs the next turn of a thread. `newSession` starts it in a new session whose
 * first prompt is built from the task again, with `prompt` appended.
 */
export async function sendTurn(
  ops: ThreadOps,
  threadId: string,
  prompt: string,
  options: { timeoutSec?: number; newSession?: boolean } = {},
): Promise<{ record: ThreadRecord; runId: string }> {
  const current = await readRecord(ops.orch.kv, threadId)
  if (current) await endIfVanished(ops, current.record)
  const message = options.newSession && current ? taskPrompt(current.record, prompt) : prompt
  return startTurn(ops.orch.kv, ops.config, threadId, message, {
    timeoutSec: options.timeoutSec,
    newSession: options.newSession,
    now: ops.now,
    launchUnit: ops.launchUnit,
  })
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
