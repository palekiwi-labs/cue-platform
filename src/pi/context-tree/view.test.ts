import { describe, expect, test } from "bun:test"
import type { Theme } from "@earendil-works/pi-coding-agent"
import { gapLevel, headerLine } from "./view"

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
