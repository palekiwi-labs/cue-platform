import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { parseFrontmatterField } from "./store-fields"

/**
 * Outstanding tasks of one context, shaped like the field a future
 * `cue context tree --json` would carry.
 */
export interface TaskCounts {
  /** Outstanding and not in progress: open, missing, legacy or unknown status. */
  open: number
  /** In progress. */
  wip: number
  /** Outstanding tasks with high or critical priority. */
  urgent: number
}

export type TaskState = "open" | "wip" | "finished"

/** Complete and closed are finished; in-progress is wip; anything else is open. */
export function taskState(status: string | null | undefined): TaskState {
  if (status === "complete" || status === "closed") return "finished"
  if (status === "in-progress") return "wip"
  return "open"
}

const URGENT = new Set(["critical", "high"])

export interface TaskFields {
  context: string
  status?: string | null
  priority?: string | null
}

/** Outstanding counts per context address; contexts with none are absent. */
export function foldTasks(tasks: Iterable<TaskFields>): Map<string, TaskCounts> {
  const out = new Map<string, TaskCounts>()
  for (const t of tasks) {
    const state = taskState(t.status)
    if (state === "finished") continue
    let c = out.get(t.context)
    if (!c) out.set(t.context, (c = { open: 0, wip: 0, urgent: 0 }))
    c[state]++
    if (URGENT.has(t.priority ?? "")) c.urgent++
  }
  return out
}

/** Status and priority of the tasks directly under `<root>/<context>/task/`. */
async function contextTasks(root: string, context: string): Promise<TaskFields[]> {
  const dir = join(root, context, "task")
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const reads = names
    .filter((n) => n.endsWith(".md"))
    .map(async (n): Promise<TaskFields | undefined> => {
      try {
        const text = await readFile(join(dir, n), "utf8")
        return {
          context,
          status: parseFrontmatterField(text, "status"),
          priority: parseFrontmatterField(text, "priority"),
        }
      } catch {
        return undefined
      }
    })
  return (await Promise.all(reads)).filter((t): t is TaskFields => t !== undefined)
}

/** Outstanding task counts of `contexts`, read from the store at `root`. */
export async function loadTaskCounts(root: string, contexts: readonly string[]): Promise<Map<string, TaskCounts>> {
  const all = await Promise.all(contexts.map((c) => contextTasks(root, c)))
  return foldTasks(all.flat())
}
