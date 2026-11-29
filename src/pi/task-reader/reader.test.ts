import { describe, expect, test } from "bun:test"
import { TaskGlance } from "./glance"
import { sortTasks, splitRef, statusCounts, type GlanceTask } from "./tasks"

const CTX = "o/r/ctx"
const t = { fg: (_: unknown, s: string) => s, bold: (s: string) => s }
const task = (name: string, status: string, priority = "normal", refs: string[] = []): GlanceTask => ({
  name,
  title: `${name} title`,
  status,
  priority,
  kind: "build",
  refs,
})
const plain = (l: string) => l.replace(/\x1b\[[0-9;]*m/g, "")

describe("splitRef", () => {
  test("same context drops the location", () => {
    expect(splitRef("o/r/ctx/note/survey.md", CTX)).toEqual({ type: "note", name: "survey", elsewhere: undefined })
  })
  test("other context in the scope names the context", () => {
    expect(splitRef("o/r/other/task/a.md", CTX)).toEqual({ type: "task", name: "a", elsewhere: "other" })
  })
  test("other scope names scope and context", () => {
    expect(splitRef("x/y/other/plan/p.md", CTX)).toEqual({ type: "plan", name: "p", elsewhere: "x/y/other" })
  })
  test("whole context", () => {
    expect(splitRef("o/r/other", CTX)).toEqual({ type: "context", name: "other", elsewhere: undefined })
    expect(splitRef("x/y/other", CTX)).toEqual({ type: "context", name: "other", elsewhere: "x/y" })
  })
})

describe("sortTasks", () => {
  test("in progress first, then open by priority, done last", () => {
    const tasks = [task("a", "complete"), task("b", "open", "low"), task("c", "open", "high"), task("d", "in-progress")]
    expect(sortTasks(tasks).map((x) => x.name)).toEqual(["d", "c", "b", "a"])
    expect(statusCounts(tasks)).toEqual([["in-progress", 1], ["open", 2], ["complete", 1]])
  })
})

describe("TaskGlance", () => {
  const tasks = [task("one", "open", "high", ["o/r/ctx/note/n1.md"]), task("two", "open", "low", ["o/r/x/task/t.md"]), task("done", "complete")]

  test("shows refs under the selected task only by default", () => {
    const lines = new TaskGlance(t, () => 40, CTX, tasks).render(100).map(plain)
    expect(lines.some((l) => l.includes("└ note    n1"))).toBe(true)
    expect(lines.some((l) => l.includes("task    t"))).toBe(false)
  })

  test("cycling refs shows them under all tasks, then none", () => {
    const g = new TaskGlance(t, () => 40, CTX, tasks)
    expect(g.cycleRefs()).toBe("all")
    let lines = g.render(100).map(plain)
    expect(lines.some((l) => l.includes("task    t  x"))).toBe(true)
    expect(g.cycleRefs()).toBe("none")
    lines = g.render(100).map(plain)
    expect(lines.some((l) => l.includes("n1"))).toBe(false)
  })

  test("hiding done tasks keeps the selection", () => {
    const g = new TaskGlance(t, () => 40, CTX, tasks)
    g.move(1)
    g.toggleDone()
    expect(g.current()?.name).toBe("two")
    expect(g.render(100).some((l) => l.includes("done title"))).toBe(false)
  })
})
