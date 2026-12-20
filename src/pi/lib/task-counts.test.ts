import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { foldTasks, loadTaskCounts, taskState } from "./task-counts"

describe("taskState", () => {
  test("complete and closed are done", () => {
    expect(taskState("complete")).toBe("done")
    expect(taskState("closed")).toBe("done")
  })
  test("in-progress is wip", () => {
    expect(taskState("in-progress")).toBe("wip")
  })
  test("missing, legacy and unknown statuses are open", () => {
    expect(taskState(undefined)).toBe("open")
    expect(taskState(null)).toBe("open")
    expect(taskState("open")).toBe("open")
    expect(taskState("inbox")).toBe("open")
    expect(taskState("in-proress")).toBe("open")
  })
})

describe("foldTasks", () => {
  test("counts tasks by state and keeps the top outstanding priority", () => {
    const m = foldTasks([
      { context: "a/b/x", status: "open", priority: "high" },
      { context: "a/b/x", status: "in-progress", priority: "normal" },
      { context: "a/b/x", status: "complete", priority: "critical" },
      { context: "a/b/y", status: "closed", priority: "critical" },
      { context: "a/b/z" },
    ])
    expect(m.get("a/b/x")).toEqual({ done: 1, wip: 1, open: 1, top: 2 })
    expect(m.get("a/b/y")).toEqual({ done: 1, wip: 0, open: 0, top: 0 })
    expect(m.get("a/b/z")).toEqual({ done: 0, wip: 0, open: 1, top: 1 })
  })
})

describe("loadTaskCounts", () => {
  test("reads task frontmatter of the given contexts from the store", async () => {
    const root = mkdtempSync(join(tmpdir(), "task-counts-"))
    const task = (ctx: string, name: string, fm: string) => {
      mkdirSync(join(root, ctx, "task"), { recursive: true })
      writeFileSync(join(root, ctx, "task", name), `---\n${fm}\n---\nbody\n`)
    }
    task("o/r/one", "a.md", "title: A\nstatus: open\npriority: critical")
    task("o/r/one", "b.md", "title: B\nstatus: 'in-progress'")
    task("o/r/one", "c.md", "title: C\nstatus: complete")
    task("o/r/two", "d.md", "title: D")
    mkdirSync(join(root, "o/r/three"), { recursive: true })
    const m = await loadTaskCounts(root, ["o/r/one", "o/r/two", "o/r/three", "o/r/missing"])
    expect(m.get("o/r/one")).toEqual({ done: 1, wip: 1, open: 1, top: 3 })
    expect(m.get("o/r/two")).toEqual({ done: 0, wip: 0, open: 1, top: 1 })
    expect(m.size).toBe(2)
  })
})
