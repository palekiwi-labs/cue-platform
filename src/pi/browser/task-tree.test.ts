import { describe, expect, test } from "bun:test"
import type { StoreArtifact } from "../task-graph/graph"
import { buildTaskTree, createdAt, parentRow, recentArtifacts, type TaskTreeRow } from "./task-tree"

const C = "o/r/c"
const art = (rel: string, fm: Record<string, unknown> = {}, ctx = C): StoreArtifact => ({
  address: `${ctx}/${rel}`,
  type: rel.split("/")[0]!,
  name: rel.split("/").slice(1).join("/").replace(/\.md$/, ""),
  frontmatter: fm,
})

const show = (rows: TaskTreeRow[]): string[] =>
  rows.map((r) => {
    const pad = "  ".repeat(r.depth)
    if (r.kind === "section") return `${pad}[${r.label}]${r.folded ? "+" : ""}`
    if (r.kind === "group") return `${pad}(${r.label} ${r.count})${r.folded ? "+" : ""}`
    if (r.kind === "task") return `${pad}T ${r.task.name}${r.ownStatus ? "!" : ""}${r.folded ? "+" : ""}`
    return `${pad}${r.artifact.type} ${r.artifact.name}${r.viaRef ? " ↗" : ""}`
  })

describe("buildTaskTree", () => {
  const artifacts = [
    art("spec/index.md"),
    art("task/root.md", { status: "in-progress", priority: "high" }),
    art("task/child.md", { parent: `${C}/task/root.md` }),
    art("task/done.md", { status: "complete" }),
    art("plan/p.md", { parent: `${C}/task/root.md` }),
    art("plan/master.md", { parent: C }),
    art("trace/handoff-a.md", { parent: `${C}/task/root.md`, created_at: 1 }),
    art("trace/handoff-b.md", { refs: [`${C}/task/root.md`], created_at: 2 }),
    art("note/shared.md", { refs: [`${C}/task/root.md`, `${C}/task/child.md`] }),
    art("note/loose.md"),
    art("note/other.md", { refs: [`${C}/task/child.md`] }, "o/r/sibling"),
    art("plan/p2.md", { parent: `${C}/task/done.md` }),
  ]

  test("sections, task forest and attachments with defaults folded", () => {
    expect(show(buildTaskTree(artifacts, C, new Set()))).toEqual([
      "[spec]",
      "  spec index",
      "[in-progress]",
      "  T root",
      "    plan p",
      "    trace handoff-b ↗",
      "    (older hand-offs 1)+",
      "    note shared ↗",
      "    T child!",
      "      note shared ↗",
      "      note other ↗",
      "[complete]+",
      "[context]",
      "  plan master",
      "[unattached]+",
    ])
  })

  test("toggled keys flip the default fold", () => {
    const toggled = new Set(["section:status:complete", "section:unattached", "unattached:note", `task:${C}/task/done.md`, `task:${C}/task/root.md#handoffs`])
    const rows = show(buildTaskTree(artifacts, C, toggled))
    expect(rows).toContain("      trace handoff-a")
    expect(rows).toContain("  T done")
    expect(rows).toContain("    plan p2")
    expect(rows.slice(-3)).toEqual(["[unattached]", "  (note 1)", "    note loose"])
  })

  test("a task parenting itself is still listed once", () => {
    const rows = buildTaskTree([art("task/x.md", { parent: `${C}/task/x.md` })], C, new Set())
    expect(show(rows)).toEqual(["[open]", "  T x"])
  })

  test("parentRow finds the enclosing node", () => {
    const rows = buildTaskTree(artifacts, C, new Set())
    const at = rows.findIndex((r) => r.kind === "item" && r.artifact.name === "p")
    expect(rows[parentRow(rows, at)]).toMatchObject({ kind: "task", key: `task:${C}/task/root.md` })
    expect(parentRow(rows, 0)).toBe(-1)
  })
})

describe("recentArtifacts", () => {
  test("own context only, newest first", () => {
    const list = recentArtifacts([
      art("note/a.md", { created_at: 1 }),
      art("note/b.md", { created_at: 3 }),
      art("note/c.md", { created_at: 9 }, "o/r/other"),
    ], C)
    expect(list.map((a) => a.name)).toEqual(["b", "a"])
  })
})

describe("createdAt", () => {
  test("tmp stamp from the path", () => {
    expect(createdAt(art("tmp/1792769248000000000-abc/d.diff"))).toBe(1792769248)
  })
})
