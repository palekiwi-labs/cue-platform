import type { StoreArtifact } from "../task-graph/graph"
import { meta } from "../lib/metadata"

/** A task as the reader lists it. */
export interface TaskRow {
  address: string
  name: string
  status: string
  priority: string
  kind?: string
}

/** Task status sections, in display order; unknown statuses follow. */
export const STATUS_ORDER = ["in-progress", "open", "complete", "closed"]

/** Status sections folded until the operator opens them. */
export const FOLDED_STATUSES: ReadonlySet<string> = new Set(["complete", "closed"])

/** Rank of a status in STATUS_ORDER, unknown statuses last. */
export function statusRank(status: string): number {
  const at = STATUS_ORDER.indexOf(status)
  return at < 0 ? STATUS_ORDER.length : at
}

export const PRIORITY_ORDER = ["critical", "high", "normal", "low"]

/** Priority carets as the artifacts browser draws them; normal and low get none. */
export const PRIORITY_ICONS: Record<string, string> = {
  critical: "»",
  high: "›",
}

export const PRIORITY_COLORS: Record<string, string> = {
  critical: "error",
  high: "warning",
}

export const STATUS_COLORS: Record<string, string> = {
  "in-progress": "warning",
  open: "accent",
  complete: "success",
  closed: "dim",
}

export const KIND_COLORS: Record<string, string> = {
  research: "syntaxFunction",
  design: "syntaxType",
  build: "syntaxKeyword",
  review: "syntaxString",
  learn: "syntaxNumber",
}

export const TYPE_COLORS: Record<string, string> = {
  task: "accent",
  plan: "syntaxKeyword",
  note: "syntaxString",
  spec: "syntaxType",
  trace: "syntaxFunction",
  context: "warning",
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

/** The task rows of `context` among `artifacts`. */
export function contextTasks(artifacts: readonly StoreArtifact[], context: string): TaskRow[] {
  return artifacts
    .filter((a) => a.type === "task" && a.address.startsWith(`${context}/task/`))
    .map((a) => ({
      address: a.address,
      name: a.name,
      status: meta(a.frontmatter, "status") ?? "open",
      priority: meta(a.frontmatter, "priority") ?? "normal",
      kind: meta(a.frontmatter, "kind"),
    }))
}

/** Whether the task is complete or closed. */
export function finished(task: { status: string }): boolean {
  return task.status === "complete" || task.status === "closed"
}

function rank(order: string[], value: string): number {
  const at = order.indexOf(value)
  return at < 0 ? order.length : at
}

/** Unfinished tasks first, each group ordered by priority, then by name. */
export function sortTasks(tasks: readonly TaskRow[]): TaskRow[] {
  return [...tasks].sort(
    (a, b) =>
      Number(finished(a)) - Number(finished(b)) ||
      rank(PRIORITY_ORDER, a.priority) - rank(PRIORITY_ORDER, b.priority) ||
      a.name.localeCompare(b.name),
  )
}

/**
 * Where a linked artifact lives, for display from `context`: nothing when
 * it is there, the context slug within the same scope, else the full
 * context address.
 */
export function whereFrom(target: string, context: string): string | undefined {
  if (target === context) return undefined
  const sameScope = target.split("/").slice(0, 2).join("/") === context.split("/").slice(0, 2).join("/")
  return sameScope ? target.split("/")[2] : target
}

/** A row of the grouped task list: a status section or a task under it. */
export type GroupRow =
  | { kind: "section"; key: string; status: string; count: number; folded: boolean }
  | { kind: "task"; key: string; task: TaskRow }

/**
 * Tasks grouped flat by their own status, sections in STATUS_ORDER and
 * tasks by priority then name; tasks of a status in `folded` are hidden.
 */
export function groupTasks(tasks: readonly TaskRow[], folded: ReadonlySet<string>): GroupRow[] {
  const statuses = [...new Set(tasks.map((t) => t.status))].sort((a, b) => statusRank(a) - statusRank(b) || a.localeCompare(b))
  const out: GroupRow[] = []
  for (const status of statuses) {
    const group = sortTasks(tasks.filter((t) => t.status === status))
    const shut = folded.has(status)
    out.push({ kind: "section", key: `status:${status}`, status, count: group.length, folded: shut })
    if (!shut) for (const task of group) out.push({ kind: "task", key: task.address, task })
  }
  return out
}
