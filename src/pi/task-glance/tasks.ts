/** A task as the glance lists it. */
export interface GlanceTask {
  name: string
  title: string
  status: string
  priority: string
  kind?: string
  refs: string[]
}

/** One ref of a task, split for display relative to the task's context. */
export interface GlanceRef {
  /** Artifact type, or "context" for a ref to a whole context. */
  type: string
  /** Artifact name without the `.md` extension, or the context slug. */
  name: string
  /**
   * Where the target lies when not in the task's context: the context
   * slug within the same scope, else the full scope (and context).
   */
  elsewhere?: string
}

export const STATUS_ORDER = ["in-progress", "open", "complete", "closed"]
export const PRIORITY_ORDER = ["critical", "high", "normal", "low"]

export const STATUS_COLORS: Record<string, string> = {
  "in-progress": "warning",
  open: "accent",
  complete: "success",
  closed: "dim",
}

export const PRIORITY_COLORS: Record<string, string> = {
  critical: "error",
  high: "warning",
  normal: "muted",
  low: "dim",
}

export const KIND_COLORS: Record<string, string> = {
  research: "syntaxFunction",
  design: "syntaxType",
  build: "syntaxKeyword",
  review: "syntaxString",
  learn: "syntaxNumber",
}

export const REF_COLORS: Record<string, string> = {
  task: "accent",
  plan: "syntaxKeyword",
  note: "syntaxString",
  spec: "syntaxType",
  trace: "syntaxFunction",
  context: "warning",
}

function rank(order: string[], value: string): number {
  const at = order.indexOf(value)
  return at < 0 ? order.length : at
}

/** Whether the task still has work outstanding. */
export function active(task: GlanceTask): boolean {
  return task.status === "in-progress" || task.status === "open"
}

/** Tasks ordered by status (in progress first, closed last), then by priority, keeping input order otherwise. */
export function sortTasks(tasks: readonly GlanceTask[]): GlanceTask[] {
  return [...tasks].sort(
    (a, b) => rank(STATUS_ORDER, a.status) - rank(STATUS_ORDER, b.status) || rank(PRIORITY_ORDER, a.priority) - rank(PRIORITY_ORDER, b.priority),
  )
}

/** Number of tasks per status, in display order; empty statuses left out. */
export function statusCounts(tasks: readonly GlanceTask[]): [string, number][] {
  const known = STATUS_ORDER.map((s): [string, number] => [s, tasks.filter((t) => t.status === s).length])
  const other = tasks.filter((t) => !STATUS_ORDER.includes(t.status)).length
  return [...known, ["other", other] as [string, number]].filter(([, n]) => n > 0)
}

/** Split canonical address `ref` for display from inside `context` (`<org>/<repo>/<context>`). */
export function splitRef(ref: string, context: string): GlanceRef {
  const parts = ref.split("/")
  const scope = scopeOf(ref)
  const sameScope = scope === scopeOf(context)
  if (parts.length <= 3) return { type: "context", name: parts[2] ?? ref, elsewhere: sameScope ? undefined : scope }
  const owner = parts.slice(0, 3).join("/")
  const elsewhere = owner === context ? undefined : sameScope ? parts[2] : owner
  return { type: parts[3]!, name: parts.slice(4).join("/").replace(/\.md$/, ""), elsewhere }
}

function scopeOf(address: string): string {
  return address.split("/").slice(0, 2).join("/")
}
