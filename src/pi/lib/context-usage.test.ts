import { describe, expect, test } from "bun:test"
import {
  buildReport,
  contextNote,
  DEFAULT_THRESHOLDS,
  formatReport,
} from "./context-usage"

describe("buildReport", () => {
  test("nominal below soft", () => {
    expect(buildReport(99_999).level).toBe("nominal")
  })

  test("exceeded_soft at the soft limit", () => {
    expect(buildReport(100_000).level).toBe("exceeded_soft")
  })

  test("critical at the hard limit", () => {
    expect(buildReport(140_000).level).toBe("critical")
  })

  test("headroom never goes negative", () => {
    const r = buildReport(200_000)
    expect(r.headroom.soft).toBe(0)
    expect(r.headroom.hard).toBe(0)
  })
})

describe("formatReport", () => {
  test("renders the checkpoint block", () => {
    const text = formatReport(buildReport(50_000))
    expect(text).toContain("Context Saturation Checkpoint")
    expect(text).toContain("Tokens: 50,000")
    expect(text).toContain("Level: NOMINAL")
  })
})

describe("contextNote", () => {
  test("level name only, no numbers", () => {
    expect(contextNote("nominal")).toBe("Context: nominal.")
    expect(contextNote("critical")).not.toMatch(/\d/)
  })
})

test("default thresholds match the opencode decision model", () => {
  expect(DEFAULT_THRESHOLDS).toEqual({ soft: 100_000, hard: 140_000 })
})
