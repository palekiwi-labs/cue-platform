import { execFile } from "node:child_process"

/**
 * Tasks of one context by state, shaped like the field a future
 * `cue context tree --json` would carry.
 */
export interface TaskCounts {
  /** Complete or closed. */
  done: number
  /** In progress. */
  wip: number
  /** Outstanding and not in progress: open, missing, legacy or unknown status. */
  open: number
  /** Highest priority among outstanding tasks: 3 critical, 2 high, 1 other, 0 none outstanding. */
  top: number
}

export type TaskState = "open" | "wip" | "done"

/** Complete and closed are done; in-progress is wip; anything else is open. */
export function taskState(status: string | null | undefined): TaskState {
  if (status === "complete" || status === "closed") return "done"
  if (status === "in-progress") return "wip"
  return "open"
}

export function priorityRank(p: string | null | undefined): number {
  return p === "critical" ? 3 : p === "high" ? 2 : 1
}

export interface TaskFields {
  context: string
  status?: string | null
  priority?: string | null
}

/** Task counts per context address; contexts without tasks are absent. */
export function foldTasks(tasks: Iterable<TaskFields>): Map<string, TaskCounts> {
  const out = new Map<string, TaskCounts>()
  for (const t of tasks) {
    let c = out.get(t.context)
    if (!c) out.set(t.context, (c = { done: 0, wip: 0, open: 0, top: 0 }))
    const state = taskState(t.status)
    c[state]++
    if (state !== "done") c.top = Math.max(c.top, priorityRank(t.priority))
  }
  return out
}

/** Task fields of `cue list --json --frontmatter` rows, keyed by context address. */
export function parseTaskRows(stdout: string): TaskFields[] {
  let rows: unknown
  try {
    rows = JSON.parse(stdout || "[]")
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  const out: TaskFields[] = []
  for (const row of rows) {
    const r = row as { address?: unknown; frontmatter?: Record<string, unknown> }
    if (typeof r?.address !== "string") continue
    const parts = r.address.split("/")
    if (parts.length !== 5 || parts[3] !== "task") continue
    const fm = r.frontmatter ?? {}
    out.push({
      context: parts.slice(0, 3).join("/"),
      status: typeof fm.status === "string" ? fm.status : null,
      priority: typeof fm.priority === "string" ? fm.priority : null,
    })
  }
  return out
}

export type CueRunner = (cwd: string, args: string[]) => Promise<string>

const MAX_BUFFER = 64 * 1024 * 1024

const runCue: CueRunner = (cwd, args) => {
  const env = { ...process.env }
  delete env.CUE_CONTEXT
  return new Promise((resolve) => {
    execFile("cue", args, { cwd, env, maxBuffer: MAX_BUFFER }, (error, stdout) => resolve(error ? "" : stdout))
  })
}

export const TASK_LIST_ARGS = ["list", "--json", "--frontmatter", "--no-root", "--scope", "store", "--archived", "-t", "task"]

/** Task counts of `contexts`, listed store-wide with `cue list`. */
export async function loadTaskCounts(
  cwd: string,
  contexts: readonly string[],
  run: CueRunner = runCue,
): Promise<Map<string, TaskCounts>> {
  const wanted = new Set(contexts)
  const tasks = parseTaskRows(await run(cwd, TASK_LIST_ARGS)).filter((t) => wanted.has(t.context))
  return foldTasks(tasks)
}
