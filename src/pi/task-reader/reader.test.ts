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
  frontmatter: { metadata: { status, priority, kind: "build" }, ...extra },
})
const artifacts: StoreArtifact[] = [
  task("done-high", "complete", "high"),
  task("low", "open", "low"),
  task("high", "in-progress", "high", { refs: [`${C}/note/n.md`, "o/r/other/task/x.md"] }),
  { address: `${C}/note/n.md`, type: "note", name: "n", frontmatter: {} },
  { address: `${C}/plan/p.md`, type: "plan", name: "p", frontmatter: { parent: `${C}/task/high.md`, metadata: { status: "open" } } },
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
  test("list rows: sections by status, slug and kind right-aligned, no status", () => {
    const lines = reader().render(60).map(plain)
    expect(lines.find((l) => l.includes(" low"))).toMatch(/│\s+low\s+build\s+│$/)
    expect(lines.find((l) => l.includes(" high"))).toMatch(/│\s+› high\s+build\s+│$/)
    const heads = lines.filter((l) => /[▸▾]/.test(l)).map((l) => l.replace(/[│\s]+/g, " ").trim())
    expect(heads).toEqual(["▾ in-progress 1", "▾ open 1", "▸ complete 1"])
    expect(lines.some((l) => l.includes("done-high"))).toBe(false)
    expect(lines.some((l) => l.includes("n.md") || l.includes("note"))).toBe(false)
  })

  test("starts on the first task, not a section", () => {
    expect(reader().current()?.name).toBe("high")
  })

  test("an active finished task opens its section", () => {
    const g = reader(`${C}/task/done-high.md`)
    expect(g.current()?.name).toBe("done-high")
    expect(g.render(60).map(plain).some((l) => l.includes("▾ complete"))).toBe(true)
  })

  test("left goes to the section then folds it, right unfolds", () => {
    const g = reader()
    g.close()
    expect(g.onSection()).toBe(true)
    g.close()
    expect(g.render(60).map(plain).some((l) => l.includes("▸ in-progress"))).toBe(true)
    expect(g.render(60).map(plain).some((l) => /\bhigh\s+build/.test(l))).toBe(false)
    g.open()
    g.move(1)
    expect(g.current()?.name).toBe("high")
  })

  test("z folds all, then unfolds all", () => {
    const g = reader()
    g.toggleAll()
    expect(g.render(60).map(plain).filter((l) => l.includes("▸")).length).toBe(3)
    g.toggleAll()
    expect(g.render(60).map(plain).some((l) => l.includes("done-high"))).toBe(true)
    expect(g.onSection()).toBe(true)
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

  test("priority picker starts on the current priority and returns the choice", () => {
    const g = reader()
    const task = g.current()!
    g.openPicker("priority")
    expect(g.pickedField()).toBe("priority")
    const lines = g.render(60).map(plain)
    expect(lines.some((l) => /set priority/.test(l))).toBe(true)
    expect(lines.some((l) => new RegExp(`${task.priority} ✓`).test(l))).toBe(true)
    g.movePicker(-10)
    expect(g.closePicker(true)).toBe("critical")
  })

  test("session target starts here, toggles to tmux and shows in the title", () => {
    const g = reader()
    expect(g.sessionTarget()).toBe("here")
    expect(plain(g.render(60)[0]!)).toContain("[here]")
    g.toggleTarget()
    expect(g.sessionTarget()).toBe("tmux")
    expect(plain(g.render(60)[0]!)).toContain("[tmux]")
  })

  test("reload keeps the highlighted task after it re-sorts", () => {
    const g = reader()
    expect(g.current()?.name).toBe("high")
    const changed = artifacts.map((a) => (a.name === "high" ? { ...a, frontmatter: { ...a.frontmatter, metadata: { ...(a.frontmatter.metadata as object), status: "complete" } } } : a))
    g.reload(contextTasks(changed, C), changed)
    expect(g.current()?.name).toBe("high")
    expect(g.current()?.status).toBe("complete")
  })

  test("switching task in details skips sections, resets the cursor and keeps the view", () => {
    const g = reader()
    g.toggleView()
    g.moveLink(2)
    g.moveTask(1)
    expect(g.view()).toBe("details")
    expect(g.current()?.name).toBe("low")
    expect(g.currentLink()?.type).toBe("context")
  })

  test("details do not open on a section", () => {
    const g = reader()
    g.move(-1)
    g.toggleView()
    expect(g.view()).toBe("list")
  })

  test("reload opens the section a task moved to", () => {
    const g = reader()
    const changed = artifacts.map((a) => (a.name === "high" ? { ...a, frontmatter: { ...a.frontmatter, metadata: { ...(a.frontmatter.metadata as object), status: "closed" } } } : a))
    g.reload(contextTasks(changed, C), changed)
    expect(g.current()?.name).toBe("high")
    expect(g.render(60).map(plain).some((l) => l.includes("▾ closed"))).toBe(true)
  })
})
