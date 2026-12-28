import { describe, expect, test } from "bun:test"
import { type CueRunner, describeResult, updateField, updateStatus } from "./mutations"

const A = "o/r/ctx/task/t.md"

describe("updateStatus", () => {
  test("runs cue update with --set status=<value> and --json and returns the changes", async () => {
    let seen: string[] = []
    const run: CueRunner = async (_cwd, args) => {
      seen = args
      return { code: 0, stdout: JSON.stringify({ address: A, changes: [{ field: "metadata.status", old: "open", new: "complete" }] }), stderr: "" }
    }
    const r = await updateStatus("/w", A, "complete", run)
    expect(seen).toEqual(["update", A, "--set", "status=complete", "--json"])
    expect(describeResult(r)).toBe("status: open -> complete")
  })

  test("returns cue's error text without the Error prefix", async () => {
    const run: CueRunner = async () => ({ code: 1, stdout: "", stderr: "Error: status is not a field of context\n" })
    const r = await updateStatus("/w", A, "open", run)
    expect(r).toEqual({ error: "status is not a field of context" })
    expect(describeResult(r)).toBe("could not update: status is not a field of context")
  })

  test("updateField passes the field as a --set assignment", async () => {
    let seen: string[] = []
    const run: CueRunner = async (_cwd, args) => {
      seen = args
      return { code: 0, stdout: JSON.stringify({ changes: [{ field: "priority", old: "normal", new: "high" }] }), stderr: "" }
    }
    const r = await updateField("/w", A, "priority", "high", run)
    expect(seen).toEqual(["update", A, "--set", "priority=high", "--json"])
    expect(describeResult(r)).toBe("priority: normal -> high")
  })

  test("an invalid status is refused without running cue", async () => {
    let ran = false
    const run: CueRunner = async () => {
      ran = true
      return { code: 0, stdout: "{}", stderr: "" }
    }
    const r = await updateStatus("/w", A, "done", run)
    expect(ran).toBe(false)
    expect("error" in r && r.error).toContain("invalid status 'done'")
  })

  test("an invalid priority is refused without running cue", async () => {
    let ran = false
    const run: CueRunner = async () => {
      ran = true
      return { code: 0, stdout: "{}", stderr: "" }
    }
    const r = await updateField("/w", A, "priority", "urgent", run)
    expect(ran).toBe(false)
    expect("error" in r).toBe(true)
  })

  test("no changes reads as unchanged", () => {
    expect(describeResult({ changes: [] })).toBe("unchanged")
  })
})
