import { describe, expect, test } from "bun:test"
import { type CueRunner, describeResult, updateField, updateStatus } from "./mutations"

const A = "o/r/ctx/task/t.md"

describe("updateStatus", () => {
  test("runs cue update with --status and --json and returns the changes", async () => {
    let seen: string[] = []
    const run: CueRunner = async (_cwd, args) => {
      seen = args
      return { code: 0, stdout: JSON.stringify({ address: A, changes: [{ field: "status", old: "open", new: "complete" }] }), stderr: "" }
    }
    const r = await updateStatus("/w", A, "complete", run)
    expect(seen).toEqual(["update", A, "--status", "complete", "--json"])
    expect(describeResult(r)).toBe("status: open -> complete")
  })

  test("returns cue's error text without the Error prefix", async () => {
    const run: CueRunner = async () => ({ code: 1, stdout: "", stderr: "Error: --status is not a field of context\n" })
    const r = await updateStatus("/w", A, "open", run)
    expect(r).toEqual({ error: "--status is not a field of context" })
    expect(describeResult(r)).toBe("could not update: --status is not a field of context")
  })

  test("updateField passes the field as its flag", async () => {
    let seen: string[] = []
    const run: CueRunner = async (_cwd, args) => {
      seen = args
      return { code: 0, stdout: JSON.stringify({ changes: [{ field: "priority", old: "normal", new: "high" }] }), stderr: "" }
    }
    const r = await updateField("/w", A, "priority", "high", run)
    expect(seen).toEqual(["update", A, "--priority", "high", "--json"])
    expect(describeResult(r)).toBe("priority: normal -> high")
  })

  test("no changes reads as unchanged", () => {
    expect(describeResult({ changes: [] })).toBe("unchanged")
  })
})
