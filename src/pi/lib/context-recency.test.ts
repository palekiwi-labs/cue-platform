import { describe, expect, test } from "bun:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import {
  contextRecency,
  formatAge,
  renderChildrenTable,
} from "./context-recency"

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = 100 * DAY

describe("formatAge", () => {
  test("picks the coarsest unit", () => {
    expect(formatAge(NOW - 3 * DAY - HOUR, NOW)).toBe("3 days ago")
    expect(formatAge(NOW - DAY, NOW)).toBe("1 day ago")
    expect(formatAge(NOW - 5 * HOUR, NOW)).toBe("5 hours ago")
    expect(formatAge(NOW - 2 * MIN, NOW)).toBe("2 minutes ago")
    expect(formatAge(NOW - 1000, NOW)).toBe("just now")
  })
})

describe("renderChildrenTable", () => {
  test("aligns columns and adds the hint when a child is active", () => {
    const out = renderChildrenTable([
      { address: "a/b/long-child", logs: 12 },
      { address: "a/b/c", logs: 0 },
    ])
    expect(out).toBe(
      [
        "<children since-last-activity>",
        "child           logs",
        "a/b/long-child    12",
        "a/b/c              0",
        "</children>",
        "Children above have logged work since this context's last activity;",
        "check their logs before answering about recent progress.",
      ].join("\n"),
    )
  })

  test("omits the hint when every child is quiet", () => {
    const out = renderChildrenTable([{ address: "a/b/c", logs: 0 }])
    expect(out).not.toContain("check their logs")
    expect(out).toContain("a/b/c")
  })

  test("is empty without children", () => {
    expect(renderChildrenTable([])).toBe("")
  })
})

/**
 * Fake store: contexts with parent links and log timestamps (ms).
 * Answers the cue calls contextRecency makes.
 */
function fakePi(store: {
  children: Record<string, string[]>
  logs: Record<string, number[]>
}): ExtensionAPI {
  const ok = (stdout: string) => ({ stdout, stderr: "", code: 0 })
  return {
    exec: async (_cmd: string, args: string[]) => {
      const ctx = args[args.indexOf("--context") + 1] ?? ""
      if (args[0] === "context") {
        const parent = args[args.length - 1]!.replace("parent=", "")
        return ok((store.children[parent] ?? []).join("\n"))
      }
      if (args[0] === "log") {
        const entries = (store.logs[ctx] ?? []).map((ms) => ({
          timestamp: ms * 1_000_000,
        }))
        return ok(JSON.stringify(entries))
      }
      return { stdout: "", stderr: "boom", code: 1 }
    },
  } as unknown as ExtensionAPI
}

describe("contextRecency", () => {
  test("counts child and grandchild logs since the last log entry", async () => {
    const last = NOW - 14 * DAY
    const pi = fakePi({
      children: { "s/top": ["s/a", "s/b"], "s/a": ["s/a1"] },
      logs: {
        "s/top": [last - DAY, last],
        "s/a": [last - DAY, last + HOUR],
        "s/a1": [last + 2 * HOUR, last + 3 * HOUR],
        "s/b": [last - 2 * DAY],
      },
    })
    const recency = await contextRecency(pi, "/w", "s/top", NOW)
    expect(recency).toContain("Last activity: 14 days ago")
    expect(recency).toContain("s/a       3")
    expect(recency).toContain("s/b       0")
    expect(recency).toContain("check their logs")
  })

  test("without a log, everything in the children counts", async () => {
    const pi = fakePi({ children: { "s/top": ["s/a"] }, logs: { "s/a": [NOW - DAY] } })
    const recency = await contextRecency(pi, "/w", "s/top", NOW)
    expect(recency).toContain("Last activity: none (no log entries)")
    expect(recency).toContain("s/a       1")
  })

  test("a context with no children shows only the last-activity line", async () => {
    const pi = fakePi({ children: {}, logs: { "s/top": [NOW - HOUR] } })
    expect(await contextRecency(pi, "/w", "s/top", NOW)).toBe("Last activity: 1 hour ago")
  })
})
