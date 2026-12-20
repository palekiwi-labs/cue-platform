import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { parseFrontmatterField } from "./store-fields"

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

/** Task counts of `contexts`, read from the store at `root`. */
export async function loadTaskCounts(root: string, contexts: readonly string[]): Promise<Map<string, TaskCounts>> {
  const all = await Promise.all(contexts.map((c) => contextTasks(root, c)))
  return foldTasks(all.flat())
}
