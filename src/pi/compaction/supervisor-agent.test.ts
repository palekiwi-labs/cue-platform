import { describe, expect, test } from "bun:test"
import { type BatchStatusReply, SupervisorCliError } from "../lib/supervisor-cli"
import type { BatchSpec } from "../../supervisor/spec"
import { COMPACTOR_TIMEOUT_SEC } from "./lock"
import { supervisorAgent } from "./pipeline"

function replying(result: object | null, calls: { spec: BatchSpec; requestId: string }[] = []) {
  return async (spec: BatchSpec, requestId: string): Promise<BatchStatusReply> => {
    calls.push({ spec, requestId })
    return { batchId: "b1", runs: [{ runId: "r1", state: "finished", result } as BatchStatusReply["runs"][number]] }
  }
}

describe("supervisorAgent", () => {
  test("submits the compactor and returns its response", async () => {
    const calls: { spec: BatchSpec; requestId: string }[] = []
    const submit = replying({ outcome: "succeeded", text: "proposal", error: null }, calls)
    const r = await supervisorAgent("prompt", "/ctx", "org/repo/ctx", "/runs/20261220-1", submit)
    expect(r).toEqual({ ok: true, text: "proposal" })
    expect(calls).toEqual([
      {
        requestId: "compaction-org__repo__ctx-20261220-1",
        spec: {
          label: "compaction",
          job: "org/repo/ctx",
          runs: [{ agent: "compactor", prompt: "prompt", cwd: "/ctx", context: "org/repo/ctx", timeoutSec: COMPACTOR_TIMEOUT_SEC }],
        },
      },
    ])
  })

  test("reports a run that did not succeed", async () => {
    const submit = replying({ outcome: "timed_out", text: null, error: "runtime limit" })
    const r = await supervisorAgent("p", "/ctx", "org/repo/ctx", "/runs/x", submit)
    expect(r).toEqual({ ok: false, text: "timed_out: runtime limit (run r1)" })
  })

  test("reports a supervisor that is unavailable", async () => {
    const submit = async (): Promise<BatchStatusReply> => {
      throw new SupervisorCliError(3, "cue-supervisor submit: supervisor unavailable or failed: no daemon")
    }
    const r = await supervisorAgent("p", "/ctx", "org/repo/ctx", "/runs/x", submit)
    expect(r).toEqual({ ok: false, text: "cue-supervisor submit: supervisor unavailable or failed: no daemon" })
  })
})
