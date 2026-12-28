import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseReport } from "./outcome"
import { collectFacts, taskContext, validateReport, writeReport, type Run } from "./report"
import { makeWorktree } from "./test-helpers"

describe("validateReport", () => {
  test("defaults questions and blockers to empty lists", () => {
    expect(validateReport({ status: "done", summary: "ok" })).toEqual({ status: "done", summary: "ok", questions: [], blockers: [] })
  })
  test("rejects a missing status or summary and non-string lists", () => {
    expect(validateReport({ status: "x", summary: "s" })).toBe("report has no valid status")
    expect(validateReport({ status: "done", summary: " " })).toBe("report has no summary")
    expect(validateReport({ status: "done", summary: "s", questions: [1] })).toBe("report questions are not a list of non-empty strings")
    expect(validateReport({ status: "done", summary: "s", questions: [" "] })).toBe("report questions are not a list of non-empty strings")
    expect(validateReport({ status: "done", summary: "s", blockers: "b" })).toBe("report blockers are not a list of non-empty strings")
  })
  test("waiting needs a question, blocked a blocker", () => {
    expect(validateReport({ status: "waiting", summary: "s" })).toBe("a waiting report needs at least one question")
    expect(validateReport({ status: "blocked", summary: "s" })).toBe("a blocked report needs at least one blocker")
  })
  test("the old status and note shape is invalid", () => {
    expect(parseReport(JSON.stringify({ status: "done", note: "ok" }))).toEqual({ kind: "invalid", reason: "report has no summary" })
  })
  test("a written report parses back", () => {
    const path = join(mkdtempSync(join(tmpdir(), "report-")), "report.json")
    const report = { status: "waiting" as const, summary: "s", questions: ["q"], blockers: [] }
    writeReport(path, report, 1)
    expect(JSON.parse(readFileSync(path, "utf8")).reportedAt).toBe(1)
    expect(parseReport(readFileSync(path, "utf8"))).toEqual({ kind: "ok", report })
  })
})

describe("collectFacts", () => {
  const task = "org/repo/ctx/task/t.md"

  test("task context is the first three segments", () => {
    expect(taskContext(task)).toBe("org/repo/ctx")
  })

  test("commits since the start head, dirty state and recent artifacts of the task context", () => {
    const dir = makeWorktree()
    const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim()
    const startHead = git("rev-parse", "HEAD")
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "second")
    writeFileSync(join(dir, "f"), "x")
    let cueArgs: string[] = []
    const exec: Run = (cmd, args, cwd) => {
      if (cmd !== "cue") return execFileSync(cmd, args, { cwd, encoding: "utf8" })
      cueArgs = args
      return JSON.stringify([
        { address: "org/repo/ctx/note/old.md", frontmatter: { created_at: 99 } },
        { address: "org/repo/ctx/note/new.md", frontmatter: { created_at: 50, updated_at: 100 } },
        { address: "org/repo/ctx/note/made.md", frontmatter: { created_at: 101 } },
      ])
    }
    const facts = collectFacts({ cwd: dir, task, startHead, startedAt: 100_500 }, exec)
    expect(facts.head).toBe(git("rev-parse", "HEAD"))
    expect(facts.commits).toHaveLength(1)
    expect(facts.commits[0]).toEndWith(" second")
    expect(facts.dirty).toBe(true)
    expect(facts.artifacts).toEqual(["org/repo/ctx/note/new.md", "org/repo/ctx/note/made.md"])
    expect(cueArgs).toContain("org/repo/ctx")
  })

  test("failed lookups leave facts empty", () => {
    const exec: Run = () => {
      throw new Error("no")
    }
    expect(collectFacts({ cwd: "/nonexistent", task, startHead: "a", startedAt: 0 }, exec)).toEqual({
      head: null,
      commits: [],
      dirty: null,
      artifacts: [],
    })
  })
})

describe("thread_report tool", () => {
  test("writes the report and terminates the turn; rejects an invalid one", async () => {
    const { registerThreadReport } = await import("./extension")
    const path = join(mkdtempSync(join(tmpdir(), "report-tool-")), "report.json")
    let tool: any
    registerThreadReport({ registerTool: (t: unknown) => (tool = t) } as any, path)
    const result = await tool.execute("id", { status: "done", summary: "ok" })
    expect(result.terminate).toBe(true)
    expect(parseReport(readFileSync(path, "utf8"))).toMatchObject({ kind: "ok", report: { status: "done", summary: "ok" } })
    await expect(tool.execute("id", { status: "waiting", summary: "s" })).rejects.toThrow("at least one question")
  })
})
