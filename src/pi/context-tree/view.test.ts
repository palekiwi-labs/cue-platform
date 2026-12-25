import { describe, expect, test } from "bun:test"
import type { Theme } from "@earendil-works/pi-coding-agent"
import { ContextTreeView, gapLevel, headerLine } from "./view"

const theme = { fg: (c: string, s: string) => `[${c}:${s}]`, bold: (s: string) => s } as unknown as Theme

describe("headerLine", () => {
  test("shows pi's figure, the tree total and the gap", () => {
    expect(headerLine(theme, 100_900, 90_500)).toBe("[accent:context tree]   pi 100.9k   tree 90.5k   [error:gap 10.4k (10%)]")
  })

  test("signs a negative gap and omits pi's figure when unknown", () => {
    expect(headerLine(theme, 10_000, 10_200)).toContain("[dim:gap -200 (-2%)]")
    expect(headerLine(theme, undefined, 500)).toBe("[accent:context tree]   tree 500")
  })

  test("colours the gap by its share", () => {
    expect([0.02, -0.05, 0.08, 0.09].map(gapLevel)).toEqual(["dim", "warning", "warning", "error"])
  })
})

describe("ContextTreeView folding", () => {
  const plain = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => `>${s}`, bold: (s: string) => s } as unknown as Theme
  const roots = [
    { kind: "group" as const, label: "a", tokens: 1, children: [{ kind: "section" as const, label: "a1", tokens: 1, children: [{ kind: "text" as const, label: "a1x", tokens: 1 }] }] },
    { kind: "group" as const, label: "b", tokens: 1, children: [{ kind: "text" as const, label: "b1", tokens: 1 }] },
  ]
  const labels = (v: ContextTreeView) => v.render(60).slice(2, -2).filter((l) => l.trim() !== "").map((l) => l.replace(/^>/, "").replace(/[▾▸]/g, "").replace(/\b(section|text)\b/, "").trim().split(/\s+/)[0])

  test("starts collapsed; z closes everything while anything is open, then opens everything", () => {
    const v = new ContextTreeView(plain, () => 20, roots, () => "h")
    expect(labels(v)).toEqual(["a", "b"])
    v.bottom()
    v.expand()
    expect(labels(v)).toEqual(["a", "b", "b1"])
    v.toggleAll()
    expect(labels(v)).toEqual(["a", "b"])
    expect(v.render(60)[3]!.startsWith(">")).toBe(true)
    v.toggleAll()
    expect(labels(v)).toEqual(["a", "a1", "a1x", "b", "b1"])
  })
})
