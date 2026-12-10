import { describe, expect, test } from "bun:test"
import type { StoreArtifact } from "../task-graph/graph"
import { TaskReader } from "./reader"
import { contextTasks, sortTasks, whereFrom } from "./tasks"

const C = "o/r/ctx"
const t = { fg: (_: unknown, s: string) => s, bg: (_: unknown, s: string) => s, bold: (s: string) => s }
const plain = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, "")
const task = (name: string, status: string, priority: string, extra: Record<string, unknown> = {}): StoreArtifact => ({
  address: `${C}/task/${name}.md`,
  type: "task",
  name,
  frontmatter: { status, priority, kind: "build", ...extra },
})
const artifacts: StoreArtifact[] = [
  task("done-high", "complete", "high"),
  task("low", "open", "low"),
  task("high", "in-progress", "high", { refs: [`${C}/note/n.md`, "o/r/other/task/x.md"] }),
  { address: `${C}/note/n.md`, type: "note", name: "n", frontmatter: {} },
  { address: `${C}/plan/p.md`, type: "plan", name: "p", frontmatter: { parent: `${C}/task/high.md`, status: "open" } },
  task("other-ctx", "open", "high"),
].map((a) => (a.name === "other-ctx" ? { ...a, address: "o/r/other/task/other-ctx.md" } : a))

const reader = (active?: string) => new TaskReader(t, () => 40, C, contextTasks(artifacts, C), artifacts, active)

describe("tasks", () => {
  test("unfinished first by priority, finished last", () => {
    expect(sortTasks(contextTasks(artifacts, C)).map((x) => x.name)).toEqual(["high", "low", "done-high"])
  })
  test("whereFrom names the context only when it differs", () => {
    expect(whereFrom(C, C)).toBeUndefined()
    expect(whereFrom("o/r/other", C)).toBe("other")
    expect(whereFrom("x/y/other", C)).toBe("x/y/other")
  })
})

describe("TaskReader", () => {
  test("list rows: icon, status, slug and kind right-aligned", () => {
    const lines = reader().render(60).map(plain)
    const row = lines.find((l) => l.includes(" low"))!
    expect(row).toMatch(/│\s+open\s+low\s+build\s+│$/)
    expect(lines.find((l) => l.includes(" high"))).toMatch(/│\s+› in-progress\s+high/)
    const kinds = lines.filter((l) => /build\s+│$/.test(l))
    expect(kinds.length).toBe(3)
    expect(new Set(kinds.map((l) => l.indexOf("build"))).size).toBe(1)
    expect(lines.some((l) => l.includes("n.md") || l.includes("note"))).toBe(false)
  })

  test("marks and starts on the active task", () => {
    const g = reader(`${C}/task/low.md`)
    expect(g.current()?.name).toBe("low")
    expect(g.render(60).map(plain).find((l) => l.includes(" low"))).toContain("◆")
  })

  test("details list parent, plans and refs of the highlighted task", () => {
    const g = reader()
    g.toggleView()
    const lines = g.render(70).map(plain)
    expect(lines.some((l) => l.includes("parent (context, none declared)"))).toBe(true)
    expect(lines.some((l) => /plan\s+p\s+open/.test(l))).toBe(true)
    expect(lines.some((l) => /task\s+x \(missing\)\s+other/.test(l))).toBe(true)
    expect(lines.some((l) => /note\s+n/.test(l))).toBe(true)
  })

  test("details cursor walks the links in section order and clamps", () => {
    const g = reader()
    g.toggleView()
    expect(g.currentLink()?.type).toBe("context")
    g.moveLink(1)
    expect(g.currentLink()?.name).toBe("p")
    g.moveLink(1)
    expect(g.currentLink()?.name).toBe("n")
    g.moveLink(1)
    expect(g.currentLink()?.name).toBe("x")
    g.moveLink(10)
    expect(g.currentLink()?.name).toBe("x")
    g.moveLink(-Infinity)
    expect(g.currentLink()?.type).toBe("context")
  })

  test("status picker starts on the current status and returns the choice", () => {
    const g = reader()
    g.openPicker()
    expect(g.isPicking()).toBe(true)
    const lines = g.render(60).map(plain)
    expect(lines.some((l) => /in-progress ✓/.test(l))).toBe(true)
    g.movePicker(1)
    expect(g.closePicker(true)).toBe("complete")
    expect(g.isPicking()).toBe(false)
    g.openPicker()
    expect(g.closePicker(false)).toBeUndefined()
  })

  test("reload keeps the highlighted task after it re-sorts", () => {
    const g = reader()
    expect(g.current()?.name).toBe("high")
    const changed = artifacts.map((a) => (a.name === "high" ? { ...a, frontmatter: { ...a.frontmatter, status: "complete" } } : a))
    g.reload(contextTasks(changed, C), changed)
    expect(g.current()?.name).toBe("high")
    expect(g.current()?.status).toBe("complete")
  })

  test("switching task in details resets the cursor and keeps the view", () => {
    const g = reader()
    g.toggleView()
    g.moveLink(2)
    g.move(1)
    expect(g.view()).toBe("details")
    expect(g.current()?.name).toBe("low")
    expect(g.currentLink()?.type).toBe("context")
  })
})
