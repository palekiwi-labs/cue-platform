import { describe, expect, test } from "bun:test"
import { deriveOutcome, parseReport } from "./outcome"

const clean = { serviceResult: "success", exitCode: "exited", exitStatus: "0" }
const done = parseReport(JSON.stringify({ status: "done", summary: "ok" }))

describe("deriveOutcome", () => {
  test("clean exit takes the report status", () => {
    expect(deriveOutcome(clean, done, false)).toEqual({
      outcome: "done",
      note: "ok",
      report: { status: "done", summary: "ok", questions: [], blockers: [] },
    })
  })
  test("missing and invalid reports are no_report", () => {
    expect(deriveOutcome(clean, parseReport(null), false).outcome).toBe("no_report")
    expect(deriveOutcome(clean, parseReport("{"), false).outcome).toBe("no_report")
    expect(deriveOutcome(clean, parseReport('{"status":"x"}'), false).outcome).toBe("no_report")
  })
  test("cancel intent wins over everything", () => {
    expect(deriveOutcome({ serviceResult: "success", exitCode: "killed", exitStatus: "TERM" }, done, true).outcome).toBe("cancelled")
  })
  test("timeout", () => {
    expect(deriveOutcome({ serviceResult: "timeout", exitCode: "killed", exitStatus: "TERM" }, done, false).outcome).toBe("timed_out")
  })
  test("exec failures are failed_to_start", () => {
    expect(deriveOutcome({ serviceResult: "exit-code", exitCode: "exited", exitStatus: "203" }, parseReport(null), false).outcome).toBe("failed_to_start")
  })
  test("signals and non-zero exits are crashes even with a report", () => {
    expect(deriveOutcome({ serviceResult: "signal", exitCode: "killed", exitStatus: "KILL" }, done, false).outcome).toBe("crashed")
    expect(deriveOutcome({ serviceResult: "exit-code", exitCode: "exited", exitStatus: "1" }, done, false).outcome).toBe("crashed")
  })
})
