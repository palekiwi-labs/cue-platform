import type { StoreArtifact } from "../task-graph/graph"

/** A task as the reader lists it. */
export interface TaskRow {
  address: string
  name: string
  status: string
  priority: string
  kind?: string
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
      status: str(a.frontmatter.status) ?? "open",
      priority: str(a.frontmatter.priority) ?? "normal",
      kind: str(a.frontmatter.kind),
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
