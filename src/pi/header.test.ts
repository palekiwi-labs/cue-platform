import { describe, expect, test } from "bun:test"
import type { Theme } from "@earendil-works/pi-coding-agent"
import { headerLines, headerTasks, revisionText } from "./header"

const t = { fg: (_c: string, s: string) => s, bold: (s: string) => s } as unknown as Theme

describe("revisionText", () => {
  test("hash, branch and dirty marker", () => {
    expect(revisionText({ hash: "33f281b", branch: "master", dirty: true }))
      .toBe("cue-platform 33f281b (master, +dirty)")
    expect(revisionText({ hash: "abc1234", dirty: false })).toBe("cue-platform abc1234 (detached)")
    expect(revisionText(undefined)).toBe("cue-platform (revision unknown)")
  })
})

const row = (name: string, context: string, status: string, created_at: number, priority = "normal") =>
  ({ name: `${name}.md`, context, frontmatter: { created_at, metadata: { status, priority } } })

describe("headerTasks", () => {
  test("open and in-progress only, wip first, each newest first, capped", () => {
    const json = JSON.stringify([
      row("old-open", "c", "open", 10),
      row("new-open", "c", "open", 30),
      row("done", "c", "complete", 50),
      row("old-wip", "c", "in-progress", 5),
      row("new-wip", "c", "in-progress", 20),
      row("gone", "c", "closed", 60),
    ])
    expect(headerTasks(json, 10).map((k) => k.slug)).toEqual(["new-wip", "old-wip", "new-open", "old-open"])
    expect(headerTasks(json, 3).map((k) => k.slug)).toEqual(["new-wip", "old-wip", "new-open"])
  })

  test("bad output gives no tasks", () => {
    expect(headerTasks("", 20)).toEqual([])
    expect(headerTasks("{}", 20)).toEqual([])
  })
})

describe("headerLines", () => {
  const rev = { hash: "abc1234", branch: "main", dirty: false }
  const tasks = headerTasks(JSON.stringify([
    row("fix-login", "auth", "in-progress", 1000 - 120, "high"),
    row("docs", "inbox", "open", 1000 - 7200, "critical"),
    row("tidy", "inbox", "open", 1000 - 86400 * 3),
  ]), 20)

  test("rows show age, short status, priority mark, slug and context", () => {
    const lines = headerLines(t, 80, rev, tasks, 1000)
    expect(lines).toContain("  repo tasks")
    expect(lines).toContain("    2m  wip  › fix-login  auth")
    expect(lines).toContain("    2h  open » docs       inbox")
    expect(lines).toContain("    3d  open   tidy       inbox")
  })

  test("narrow terminals cut the context first", () => {
    const lines = headerLines(t, 26, rev, tasks, 1000)
    expect(lines[5]).toStartWith("    2m  wip  › fix-login ")
    expect(lines[5]).toEndWith("…\u001b[0m")
  })

  test("narrow terminals get the one-line logo", () => {
    expect(headerLines(t, 20, rev, [], 0)).toContain("  cue platform")
  })

  test("no tasks shows no list", () => {
    expect(headerLines(t, 80, rev, [], 0).join("\n")).not.toContain("repo tasks")
  })

  test("loading state before tasks arrive", () => {
    expect(headerLines(t, 80, rev, undefined, 0)).toContain("  loading…")
  })
})
