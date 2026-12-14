import { contextOf, parentOf, refsOf, type StoreArtifact } from "../task-graph/graph"
import { finished, sortTasks, type TaskRow } from "../task-reader/tasks"

/** A node of the task tree, flattened in display order. */
export type TaskTreeRow =
  | { kind: "section"; key: string; label: string; count: number; folded: boolean; depth: 0; status?: string }
  | {
      kind: "task"
      key: string
      task: TaskRow
      artifact: StoreArtifact
      depth: number
      folded: boolean
      count: number
      /** The task's status differs from the status section it sits in. */
      ownStatus: boolean
    }
  | {
      kind: "item"
      key: string
      artifact: StoreArtifact
      depth: number
      /** Placed here through the task's refs, not its parent. */
      viaRef: boolean
    }
  | { kind: "group"; key: string; label: string; count: number; depth: number; folded: boolean }

/** Task status sections, in display order; unknown statuses follow. */
export const STATUS_ORDER = ["in-progress", "open", "complete", "closed"]

/** Unattached types in display order; others follow alphabetically. */
const UNATTACHED_ORDER = ["plan", "note", "trace", "review", "bin", "tmp"]

const TMP_STAMP = /\/tmp\/(\d{19})-[^/]+\//

/** Unix seconds an artifact was created: its frontmatter, else a tmp path stamp. */
export function createdAt(a: StoreArtifact): number | null {
  const v = a.frontmatter.created_at
  if (typeof v === "number" && Number.isFinite(v)) return v
  const m = TMP_STAMP.exec(`/${a.address}`)
  return m ? Math.floor(Number(m[1]) / 1e9) : null
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined)

export function taskRow(a: StoreArtifact): TaskRow {
  return {
    address: a.address,
    name: a.name,
    status: str(a.frontmatter.status) ?? "open",
    priority: str(a.frontmatter.priority) ?? "normal",
    kind: str(a.frontmatter.kind),
  }
}

const isHandoff = (a: StoreArtifact): boolean => a.type === "trace" && a.name.startsWith("handoff")

const newestFirst = (a: StoreArtifact, b: StoreArtifact): number =>
  (createdAt(b) ?? 0) - (createdAt(a) ?? 0) || a.address.localeCompare(b.address)

const ITEM_ORDER = ["plan", "spec", "note", "trace", "review", "task", "bin", "tmp"]
const itemRank = (a: StoreArtifact): number => {
  const i = ITEM_ORDER.indexOf(a.type)
  return i < 0 ? ITEM_ORDER.length : i
}

/** Keys folded until the operator toggles them: finished tasks, older hand-offs, unattached things. */
export function defaultFolded(key: string, finishedTasks: ReadonlySet<string>): boolean {
  if (key === "section:unattached") return true
  if (key === "section:status:complete" || key === "section:status:closed") return true
  if (key.startsWith("unattached:")) return true
  if (key.endsWith("#handoffs")) return true
  return key.startsWith("task:") && finishedTasks.has(key)
}

/**
 * Artifacts of `context` arranged around its tasks: the spec, the task
 * forest by `parent:` with each task's plans, hand-offs and referrers
 * beneath it, artifacts parented to the context, then everything left
 * over grouped by type. `artifacts` may span the whole scope, so
 * referrers from sibling contexts appear under the tasks they name.
 * `toggled` holds keys whose fold state differs from the default.
 */
export function buildTaskTree(
  artifacts: readonly StoreArtifact[],
  context: string,
  toggled: ReadonlySet<string>,
): TaskTreeRow[] {
  const own = artifacts.filter((a) => contextOf(a.address) === context)
  const tasks = own.filter((a) => a.type === "task")
  const taskSet = new Set(tasks.map((t) => t.address))
  const finishedKeys = new Set(tasks.filter((t) => finished(taskRow(t))).map((t) => `task:${t.address}`))
  const isFolded = (key: string) => defaultFolded(key, finishedKeys) !== toggled.has(key)

  const kids = new Map<string, StoreArtifact[]>()
  const attached = new Map<string, { artifact: StoreArtifact; viaRef: boolean }[]>()
  const placed = new Set<string>()
  for (const a of artifacts) {
    const parent = parentOf(a)
    if (a.type === "task" && taskSet.has(a.address)) {
      if (parent && taskSet.has(parent) && parent !== a.address) {
        kids.set(parent, [...(kids.get(parent) ?? []), a])
      }
      continue
    }
    if (parent && taskSet.has(parent)) {
      attached.set(parent, [...(attached.get(parent) ?? []), { artifact: a, viaRef: false }])
      placed.add(a.address)
    }
    for (const ref of new Set(refsOf(a))) {
      if (ref === parent || !taskSet.has(ref)) continue
      attached.set(ref, [...(attached.get(ref) ?? []), { artifact: a, viaRef: true }])
      placed.add(a.address)
    }
  }
  const roots = tasks.filter((t) => {
    const parent = parentOf(t)
    return !(parent && taskSet.has(parent) && parent !== t.address)
  })
  const ordered = (list: StoreArtifact[]) => {
    const rows = sortTasks(list.map(taskRow))
    return rows.map((r) => list.find((a) => a.address === r.address)!)
  }

  const out: TaskTreeRow[] = []
  const section = (label: string, count: number, status?: string): boolean => {
    const key = status ? `section:status:${status}` : `section:${label}`
    const folded = isFolded(key)
    out.push({ kind: "section", key, label, count, folded, depth: 0, status })
    return !folded
  }

  const specs = own.filter((a) => a.type === "spec").sort(newestFirst)
  if (specs.length > 0 && section("spec", specs.length)) {
    for (const s of specs) out.push({ kind: "item", key: `spec>${s.address}`, artifact: s, depth: 1, viaRef: false })
  }

  const subtreeSize = (t: StoreArtifact, seen: Set<string>): number => {
    if (seen.has(t.address)) return 0
    seen.add(t.address)
    const items = attached.get(t.address)?.length ?? 0
    return (kids.get(t.address) ?? []).reduce((n, k) => n + 1 + subtreeSize(k, seen), items)
  }
  const visitTask = (t: StoreArtifact, depth: number, seen: Set<string>, group: string): void => {
    if (seen.has(t.address)) return
    seen.add(t.address)
    const key = `task:${t.address}`
    const folded = isFolded(key)
    const children = kids.get(t.address) ?? []
    const items = attached.get(t.address) ?? []
    out.push({
      kind: "task", key, task: taskRow(t), artifact: t, depth, folded,
      count: subtreeSize(t, new Set()), ownStatus: taskRow(t).status !== group,
    })
    if (folded) return
    const handoffs = items.filter((i) => isHandoff(i.artifact)).sort((a, b) => newestFirst(a.artifact, b.artifact))
    const others = items
      .filter((i) => !isHandoff(i.artifact))
      .sort((a, b) => itemRank(a.artifact) - itemRank(b.artifact) || newestFirst(a.artifact, b.artifact))
    const item = (i: { artifact: StoreArtifact; viaRef: boolean }, d: number) =>
      out.push({ kind: "item", key: `${key}>${i.artifact.address}`, artifact: i.artifact, depth: d, viaRef: i.viaRef })
    const plans = others.filter((i) => i.artifact.type === "plan")
    for (const i of plans) item(i, depth + 1)
    if (handoffs.length > 0) {
      item(handoffs[0]!, depth + 1)
      if (handoffs.length > 1) {
        const gkey = `${key}#handoffs`
        const gfolded = isFolded(gkey)
        out.push({ kind: "group", key: gkey, label: "older hand-offs", count: handoffs.length - 1, depth: depth + 1, folded: gfolded })
        if (!gfolded) for (const h of handoffs.slice(1)) item(h, depth + 2)
      }
    }
    for (const i of others.filter((i) => i.artifact.type !== "plan")) item(i, depth + 1)
    for (const k of ordered(children)) visitTask(k, depth + 1, seen, group)
  }
  const seen = new Set<string>()
  const tops = [...roots]
  const reached = new Set<string>()
  const mark = (t: StoreArtifact): void => {
    if (reached.has(t.address)) return
    reached.add(t.address)
    for (const k of kids.get(t.address) ?? []) mark(k)
  }
  roots.forEach(mark)
  for (const t of tasks) {
    if (reached.has(t.address)) continue
    tops.push(t)
    mark(t)
  }
  const statuses = [...new Set(tops.map((t) => taskRow(t).status))].sort((a, b) => {
    const ra = STATUS_ORDER.indexOf(a)
    const rb = STATUS_ORDER.indexOf(b)
    return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.localeCompare(b)
  })
  for (const status of statuses) {
    const group = ordered(tops.filter((t) => taskRow(t).status === status))
    if (!section(status, group.length, status)) continue
    for (const t of group) visitTask(t, 1, seen, status)
  }

  const contextual = own
    .filter((a) => a.type !== "task" && a.type !== "spec" && !placed.has(a.address) && parentOf(a) === context)
    .sort((a, b) => itemRank(a) - itemRank(b) || newestFirst(a, b))
  if (contextual.length > 0 && section("context", contextual.length)) {
    for (const a of contextual) out.push({ kind: "item", key: `context>${a.address}`, artifact: a, depth: 1, viaRef: false })
  }

  const rest = own.filter(
    (a) => a.type !== "task" && a.type !== "spec" && !placed.has(a.address) && parentOf(a) !== context,
  )
  if (rest.length > 0 && section("unattached", rest.length)) {
    const types = [...new Set(rest.map((a) => a.type))].sort((a, b) => {
      const ra = UNATTACHED_ORDER.indexOf(a)
      const rb = UNATTACHED_ORDER.indexOf(b)
      return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.localeCompare(b)
    })
    for (const type of types) {
      const list = rest.filter((a) => a.type === type).sort(newestFirst)
      const key = `unattached:${type}`
      const folded = isFolded(key)
      out.push({ kind: "group", key, label: type, count: list.length, depth: 1, folded })
      if (!folded) for (const a of list) out.push({ kind: "item", key: `${key}>${a.address}`, artifact: a, depth: 2, viaRef: false })
    }
  }
  return out
}

/** The context's own artifacts, strictly newest first, for the recent layout. */
export function recentArtifacts(artifacts: readonly StoreArtifact[], context: string): StoreArtifact[] {
  return artifacts.filter((a) => contextOf(a.address) === context).sort(newestFirst)
}

/** Whether a row can be folded. */
export const foldable = (r: TaskTreeRow): boolean =>
  r.kind === "section" || r.kind === "group" || (r.kind === "task" && r.count > 0)

/**
 * Index of the nearest row above `at` that is shallower: the node `at`
 * sits under. -1 for top-level rows.
 */
export function parentRow(rows: readonly TaskTreeRow[], at: number): number {
  const depth = rows[at]?.depth ?? 0
  for (let i = at - 1; i >= 0; i--) if (rows[i]!.depth < depth) return i
  return -1
}
