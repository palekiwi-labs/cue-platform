import { describe, expect, test } from "bun:test"
import { DEFAULT_THRESHOLDS } from "./context-usage"
import {
  sessionThresholds,
  setSessionThresholds,
  thresholdsError,
  thresholdsOf,
  THRESHOLDS_TYPE,
} from "./session-thresholds"

describe("thresholdsError", () => {
  test("accepts the defaults with and without a window", () => {
    expect(thresholdsError(DEFAULT_THRESHOLDS)).toBeNull()
    expect(thresholdsError(DEFAULT_THRESHOLDS, 200_000)).toBeNull()
  })

  test("requires strictly increasing values", () => {
    expect(thresholdsError({ soft: 150_000, hard: 140_000 })).toMatch(/soft/)
  })

  test("hard may equal but not exceed a known window", () => {
    expect(thresholdsError({ soft: 2, hard: 128_000 }, 128_000)).toBeNull()
    expect(thresholdsError(DEFAULT_THRESHOLDS, 128_000)).toMatch(/context window/)
  })

  test("rejects non-positive and fractional values", () => {
    expect(thresholdsError({ soft: 0, hard: 3 })).not.toBeNull()
    expect(thresholdsError({ soft: 1.5, hard: 3 })).not.toBeNull()
  })
})

describe("session thresholds in the transcript", () => {
  const entry = (data: unknown) => ({ type: "custom", customType: THRESHOLDS_TYPE, data })

  test("defaults when the branch has no thresholds entry", () => {
    expect(sessionThresholds([])).toEqual(DEFAULT_THRESHOLDS)
    expect(thresholdsOf({})).toEqual(DEFAULT_THRESHOLDS)
  })

  test("the newest valid entry wins", () => {
    const branch = [
      entry({ soft: 120_000, hard: 160_000 }),
      { type: "message" },
      entry({ soft: 125_000, hard: 170_000 }),
      entry({ soft: 2, hard: 1 }),
    ]
    expect(sessionThresholds(branch)).toEqual({ soft: 125_000, hard: 170_000 })
  })

  test("ignores other custom types and custom messages", () => {
    const t = { soft: 120_000, hard: 160_000 }
    expect(sessionThresholds([{ type: "custom", customType: "cue-context", data: t }])).toEqual(DEFAULT_THRESHOLDS)
    expect(sessionThresholds([{ type: "custom_message", customType: THRESHOLDS_TYPE, data: t }])).toEqual(DEFAULT_THRESHOLDS)
  })

  test("setSessionThresholds appends valid values only", () => {
    const appended: [string, unknown][] = []
    const pi = { appendEntry: (type: string, data: unknown) => appended.push([type, data]) }
    expect(setSessionThresholds(pi, { soft: 120_000, hard: 160_000 }, 200_000)).toBeNull()
    expect(setSessionThresholds(pi, { soft: 2, hard: 300_000 }, 200_000)).not.toBeNull()
    expect(appended).toEqual([[THRESHOLDS_TYPE, { soft: 120_000, hard: 160_000 }]])
  })
})
