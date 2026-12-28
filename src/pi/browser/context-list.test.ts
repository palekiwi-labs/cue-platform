import { describe, expect, test } from "bun:test"
import { visibleWidth } from "@earendil-works/pi-tui"
import { contextLine, shownContexts, taskBar, temperature, treeRows } from "./context-list"
import { parseContextTree, sortFlatContexts } from "./model"

const rows = parseContextTree(JSON.stringify({ roots: [{
  context: "parent", scope: "org/repo", children: [{
    context: "child", scope: "org/repo", children: [],
  }],
}] }))
const folds = new Set(["org/repo/parent"])

test("contexts default to folded tree; flat ignores and preserves folds", () => {
  expect(shownContexts(rows, "", rows, folds).map(r => r.slug)).toEqual(["parent"])
  expect(shownContexts(rows, "", rows, folds, true).map(r => r.slug)).toEqual(["child", "parent"])
  expect(shownContexts(rows, "", rows, folds).map(r => r.slug)).toEqual(["parent"])
})

test("flat recent omits ancestor-only rows, queries respect the recency window", () => {
  const recent = rows.map(r => ({ ...r, ancestorOnly: r.slug === "parent" }))
  expect(shownContexts(rows, "", recent, folds, true).map(r => r.slug)).toEqual(["child"])
  expect(shownContexts(rows, "parent", recent, folds, true).map(r => r.slug)).toEqual([])
  expect(shownContexts(rows, "parent", rows, folds, true).map(r => r.slug)).toEqual(["parent"])
})

test("flat lists sort by pinned then recency, never-logged last", () => {
  const mk = (slug: string, lastLoggedAt: number | null, pinned = false) =>
    ({ ...rows[1]!, slug, address: `org/repo/${slug}`, pinned, lastLoggedAt }) as typeof rows[number]
  const list = [mk("old", 100), mk("never", null), mk("new", 300), mk("pinned", 50, true)]
  expect(sortFlatContexts(list).map(r => r.slug)).toEqual(["pinned", "new", "old", "never"])
})

test("a cut slug emits no ANSI reset, so the selection background survives", () => {
  const theme = { fg: (_: string, s: string) => `\x1b[2m${s}\x1b[22m` } as never
  const long = { ...rows[1]!, slug: "a-very-long-context-slug-that-does-not-fit" }
  const opts = { tree: true, here: undefined, mixed: false, hidden: new Map(), now: 0 }
  const line = contextLine(theme, long, { ...opts, slugWidth: 60, width: 80 })
  expect(line).not.toContain("\x1b[0m")
  expect(line).toContain("…")
  expect(visibleWidth(line)).toBe(80)
  // Wide rows lift the 40-column cap: the slug fits at 45% of 120.
  const wide = contextLine(theme, long, { ...opts, slugWidth: 50, width: 120 })
  expect(wide).toContain(long.slug)
})

describe("taskBar", () => {
  const bar = (done: number, wip: number, open: number) =>
    taskBar({ done, wip, open, top: 1 }).map((c) => ({ done: "■", wip: "▩", waiting: "□" })[c]).join("")
  test("fills from the left: done, in progress, waiting", () => {
    expect(bar(0, 0, 3)).toBe("□□□")
    expect(bar(0, 1, 2)).toBe("▩□□")
    expect(bar(0, 3, 0)).toBe("▩▩▩")
    expect(bar(2, 0, 3)).toBe("■□□")
    expect(bar(2, 1, 3)).toBe("■▩□")
    expect(bar(2, 1, 0)).toBe("■■▩")
    expect(bar(2, 0, 1)).toBe("■■□")
    expect(bar(3, 0, 0)).toBe("■■■")
  })
  test("narrows to one cell per task below three tasks", () => {
    expect(bar(0, 0, 1)).toBe("□")
    expect(bar(0, 1, 0)).toBe("▩")
    expect(bar(1, 0, 0)).toBe("■")
    expect(bar(1, 1, 0)).toBe("■▩")
    expect(bar(1, 0, 1)).toBe("■□")
    expect(bar(0, 1, 1)).toBe("▩□")
    expect(bar(0, 0, 2)).toBe("□□")
  })
})

describe("temperature", () => {
  const now = 10 * 86400
  const c = (top: number) => ({ done: 0, wip: 0, open: 1, top })
  test("adds top outstanding priority and recency", () => {
    expect(temperature(c(3), now - 3600, now)).toBe("hot")
    expect(temperature(c(2), now - 3600, now)).toBe("hot")
    expect(temperature(c(3), null, now)).toBe("warm")
    expect(temperature(c(2), now - 3 * 86400, now)).toBe("warm")
    expect(temperature(c(1), null, now)).toBe("neutral")
    expect(temperature(undefined, now - 3600, now)).toBe("neutral")
    expect(temperature(undefined, null, now)).toBe("cool")
  })
})

describe("projects", () => {
  const forest = parseContextTree(JSON.stringify({ roots: [{
    context: "area", scope: "org/repo", children: [
      { context: "proj", scope: "org/repo", metadata: { kind: "project" }, children: [
        { context: "member", scope: "org/repo", children: [] },
      ] },
      // A top-level kind is not read; only metadata.kind marks a project.
      { context: "other", scope: "org/repo", kind: "project", children: [] },
    ],
  }] }))

  test("the tree parses kind from metadata only", () => {
    expect(forest.find(r => r.slug === "proj")?.kind).toBe("project")
    expect(forest.find(r => r.slug === "other")?.kind).toBeUndefined()
  })

  test("projects only keeps projects with their ancestors as scaffolding, ignoring recency", () => {
    const shown = treeRows(forest, true, 1e12, 1, true)
    expect(shown.map(r => [r.slug, r.ancestorOnly])).toEqual([["area", true], ["proj", false]])
  })

  test("project slugs render bracketed in blue", () => {
    const theme = { fg: (_: string, s: string) => s } as never
    const opts = { tree: false, here: undefined, mixed: false, hidden: new Map(), now: 0, slugWidth: 20, width: 60 }
    expect(contextLine(theme, forest.find(r => r.slug === "proj")!, opts)).toContain("\x1b[94m[proj]\x1b[39m")
    expect(contextLine(theme, forest.find(r => r.slug === "other")!, opts)).not.toContain("\x1b[94m")
  })
})
