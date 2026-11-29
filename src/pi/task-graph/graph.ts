/** One artifact of the store as `cue list --json --frontmatter` reports it, keyed by canonical address. */
export interface StoreArtifact {
  address: string
  type: string
  name: string
  frontmatter: Record<string, unknown>
}

/** One end of an association, resolved against the loaded artifacts when possible. */
export interface Link {
  address: string
  /** Artifact type, or "context" for a context address. */
  type: string
  /** Artifact name without `.md`, or the context slug. */
  name: string
  /** Canonical address of the context holding the target. */
  context: string
  status?: string
  title?: string
  /** False when the target is not among the loaded artifacts. */
  known: boolean
}

/** A task and every artifact it is associated with, in both directions. */
export interface TaskGraph {
  task: StoreArtifact
  /** The declared parent, else the task's own context. */
  parent: Link
  /** True when the task declares no parent and `parent` is its context. */
  implicitParent: boolean
  /** Tasks whose parent is this task. */
  children: Link[]
  /** Plans whose parent is this task. */
  plans: Link[]
  /** Hand-off traces naming this task as parent or ref. */
  handoffs: Link[]
  /** Addresses this task lists in its refs. */
  refs: Link[]
  /** Other artifacts listing this task in their refs. */
  referencedBy: Link[]
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

/** The frontmatter `refs` as a list, accepting a lone string. */
export function refsOf(artifact: StoreArtifact): string[] {
  const refs = artifact.frontmatter.refs
  if (typeof refs === "string") return [refs]
  return Array.isArray(refs) ? refs.filter((r): r is string => typeof r === "string") : []
}

export function parentOf(artifact: StoreArtifact): string | undefined {
  return str(artifact.frontmatter.parent)
}

/** Canonical address of the context holding `address`. */
export function contextOf(address: string): string {
  return address.split("/").slice(0, 3).join("/")
}

/**
 * Artifacts from `cue list --json --frontmatter` output, addressed by
 * stripping the `store` root from each path; rows outside it are dropped.
 */
export function parseList(stdout: string, store: string): StoreArtifact[] {
  let rows: unknown
  try {
    rows = JSON.parse(stdout || "[]")
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  const prefix = store.replace(/\/+$/, "") + "/"
  const out: StoreArtifact[] = []
  for (const row of rows) {
    const r = row as Record<string, unknown>
    const path = str(r?.path)
    const type = str(r?.type)
    if (!path || !type || !path.startsWith(prefix)) continue
    const address = path.slice(prefix.length)
    const parts = address.split("/")
    out.push({
      address,
      type,
      name: parts.slice(4).join("/").replace(/\.md$/, ""),
      frontmatter: (r.frontmatter ?? {}) as Record<string, unknown>,
    })
  }
  return out
}

function link(address: string, index: Map<string, StoreArtifact>): Link {
  const parts = address.split("/")
  const hit = index.get(address)
  if (parts.length <= 3) return { address, type: "context", name: parts[parts.length - 1] ?? address, context: address, known: true }
  return {
    address,
    type: parts[3]!,
    name: parts.slice(4).join("/").replace(/\.md$/, ""),
    context: contextOf(address),
    status: hit ? str(hit.frontmatter.status) : undefined,
    title: hit ? str(hit.frontmatter.title) : undefined,
    known: hit !== undefined,
  }
}

function isHandoff(artifact: StoreArtifact): boolean {
  return artifact.type === "trace" && artifact.name.startsWith("handoff")
}

/**
 * Associations of `task` among `artifacts`: its parent (declared, else
 * its context) and refs, plus the children, plans, hand-offs and
 * referrers that point at it. Incoming links are only as complete as
 * the artifacts loaded.
 */
export function taskGraph(task: StoreArtifact, artifacts: readonly StoreArtifact[]): TaskGraph {
  const index = new Map(artifacts.map((a) => [a.address, a]))
  const declared = parentOf(task)
  const children: Link[] = []
  const plans: Link[] = []
  const handoffs: Link[] = []
  const referencedBy: Link[] = []
  for (const a of artifacts) {
    if (a.address === task.address) continue
    const parented = parentOf(a) === task.address
    const referenced = refsOf(a).includes(task.address)
    if (!parented && !referenced) continue
    const l = link(a.address, index)
    if (isHandoff(a)) handoffs.push(l)
    else if (parented && a.type === "task") children.push(l)
    else if (parented && a.type === "plan") plans.push(l)
    else referencedBy.push(l)
  }
  return {
    task,
    parent: link(declared ?? contextOf(task.address), index),
    implicitParent: declared === undefined,
    children,
    plans,
    handoffs,
    refs: refsOf(task).map((r) => link(r, index)),
    referencedBy,
  }
}
