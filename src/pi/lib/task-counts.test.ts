import { describe, expect, test } from "bun:test"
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
  test("folds store-wide cue list task rows of the given contexts", async () => {
    const row = (address: string, frontmatter: Record<string, unknown>) => ({ address, type: "task", frontmatter: { created_at: 1, metadata: frontmatter } })
    const stdout = JSON.stringify([
      row("o/r/one/task/a.md", { status: "open", priority: "critical" }),
      row("o/r/one/task/b.md", { status: "in-progress" }),
      row("o/r/one/task/c.md", { status: "complete" }),
      row("o/r/one/task/sub/d.md", { status: "open" }),
      row("o/r/two/task/d.md", {}),
      row("o/r/other/task/e.md", { status: "open" }),
    ])
    let seen: string[] = []
    const m = await loadTaskCounts("/cwd", ["o/r/one", "o/r/two", "o/r/missing"], async (_cwd, args) => {
      seen = args
      return stdout
    })
    expect(seen).toEqual(["list", "--json", "--frontmatter", "--no-root", "--scope", "store", "--archived", "-t", "task"])
    expect(m.get("o/r/one")).toEqual({ done: 1, wip: 1, open: 1, top: 3 })
    expect(m.get("o/r/two")).toEqual({ done: 0, wip: 0, open: 1, top: 1 })
    expect(m.size).toBe(2)
  })

  test("unparseable output yields no counts", async () => {
    const m = await loadTaskCounts("/cwd", ["o/r/one"], async () => "not json")
    expect(m.size).toBe(0)
  })
})
