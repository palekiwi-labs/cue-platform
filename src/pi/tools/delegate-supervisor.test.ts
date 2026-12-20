import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_GUARDRAIL } from "../lib/delegate-helpers"
import { delegateTool } from "./delegate"
import { delegateStatusTool } from "./delegate-supervisor"

const ROSTER = {
  timeoutSec: 900,
  models: { opus: { id: "9r/opus", thinking: "low" }, haiku: { id: "9r/haiku" } },
  agents: { explore: { description: "reads code", models: ["haiku", "opus"] } },
}

const PROMPT = "Find where the roster is parsed and report the file and function names."

let dir: string
let savedPath: string | undefined

function fakeSupervisor(script: string) {
  writeFileSync(join(dir, "roster.json"), JSON.stringify(ROSTER))
  const path = join(dir, "cue-supervisor")
  writeFileSync(
    path,
    `#!/usr/bin/env bash\necho "$@" >> "${dir}/calls"\nif [ "$1" = agents ]; then cat "${dir}/roster.json"; exit 0; fi\n` +
      `if [ "$1" = submit ]; then cat > "${dir}/spec.json"; fi\n${script}\n`,
  )
  chmodSync(path, 0o755)
}

function calls(): string[] {
  return readFileSync(join(dir, "calls"), "utf8").trim().split("\n")
}

function context() {
  return { cwd: dir, sessionManager: { getBranch: () => [], getCwd: () => dir } } as never
}

const succeeded = (runId: string) => ({
  runId,
  state: "finished",
  result: { outcome: "succeeded", text: "found it", error: null, turns: 2, usage: { cost: 0.01 }, model: "9r/haiku" },
})

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "delegate-sup-"))
  savedPath = process.env.PATH
  process.env.PATH = `${dir}:${process.env.PATH}`
})

afterEach(() => {
  process.env.PATH = savedPath
})

describe("delegate tool", () => {
  test("schema and description come from cue-supervisor agents", () => {
    fakeSupervisor("exit 0")
    const tool = delegateTool(dir)
    const params = tool.parameters as { properties: { background?: { description?: string } } }
    expect(params.properties.background?.description?.startsWith(BACKGROUND_GUARDRAIL)).toBe(true)
    expect(tool.description).toContain("- explore [haiku*, opus]: reads code")
    expect(tool.description).not.toContain("cue-agent")
  })

  test("an unavailable supervisor leaves an empty roster and says so", () => {
    process.env.PATH = dir
    const tool = delegateTool(dir)
    expect(tool.description).toContain("cue-supervisor roster unavailable at load")
  })

  test("foreground submits a native spec and formats the receipt", async () => {
    fakeSupervisor(
      `echo "batch b1: r1" >&2; echo '${JSON.stringify({ batchId: "b1", label: "x", runs: [succeeded("r1")] })}'; exit 0`,
    )
    const tool = delegateTool(dir)
    const result = await tool.execute(
      "call-1",
      { prompt: PROMPT, tasks: [{ agent: "explore", model: "opus", worktree: true }], context: "o/r/c" },
      undefined,
      undefined as never,
      context(),
    )
    const spec = JSON.parse(readFileSync(join(dir, "spec.json"), "utf8"))
    expect(spec.runs).toEqual([
      { cwd: dir, context: "o/r/c", prompt: PROMPT, agent: "explore", model: "opus", worktree: { base: "HEAD" } },
    ])
    expect(spec.label).toBe("explore: Find where the roster is parsed...")
    expect(calls()).toContain("submit --request-id delegate-call-1 -")
    expect((result.content[0] as { text: string }).text).toContain("found it")
  })

  test("a failed run (exit 1) still returns its receipt", async () => {
    const failed = { runId: "r1", state: "finished", result: { outcome: "failed", text: "", error: "boom", turns: 1, usage: { cost: 0 } } }
    fakeSupervisor(`echo '${JSON.stringify({ batchId: "b1", runs: [failed] })}'; exit 1`)
    const result = await delegateTool(dir).execute(
      "c", { prompt: PROMPT, tasks: [{ agent: "explore" }], context: "o/r/c" }, undefined, undefined as never, context(),
    )
    expect((result.content[0] as { text: string }).text).toContain("error: boom")
  })

  test("a rejected spec surfaces the CLI message", async () => {
    fakeSupervisor(`echo "invalid_request: nope" >&2; exit 2`)
    const run = delegateTool(dir).execute(
      "c", { prompt: PROMPT, tasks: [{ agent: "explore" }], context: "o/r/c" }, undefined, undefined as never, context(),
    )
    await expect(run).rejects.toThrow(/rejected: invalid_request: nope/)
  })

  test("background submits with --detach and returns the batch id", async () => {
    fakeSupervisor(`echo '{"batchId":"b2","runIds":["r9"]}'`)
    const result = await delegateTool(dir).execute(
      "c", { prompt: PROMPT, tasks: [{ agent: "explore" }], context: "o/r/c", background: true }, undefined, undefined as never, context(),
    )
    expect(calls()).toContain("submit --detach --request-id delegate-c -")
    expect(result.details).toEqual({ batch_id: "b2", run_ids: ["r9"] })
  })

  test("abort interrupts the submit child, which exits 130", async () => {
    fakeSupervisor(`echo "batch b3: r1" >&2; trap 'exit 130' INT; for i in $(seq 50); do sleep 0.1; done`)
    const controller = new AbortController()
    const run = delegateTool(dir).execute(
      "c", { prompt: PROMPT, tasks: [{ agent: "explore" }], context: "o/r/c" }, controller.signal, undefined as never, context(),
    )
    setTimeout(() => controller.abort(), 300)
    await expect(run).rejects.toThrow(/aborted/)
    expect(calls().some((c) => c.startsWith("cancel"))).toBe(false)
  })

  test("abort cancels the batch itself when the child does not exit 130", async () => {
    fakeSupervisor(`if [ "$1" = cancel ]; then echo '{}'; exit 0; fi; echo "batch b4: r1" >&2; trap 'exit 1' INT; for i in $(seq 50); do sleep 0.1; done`)
    const controller = new AbortController()
    const run = delegateTool(dir).execute(
      "c", { prompt: PROMPT, tasks: [{ agent: "explore" }], context: "o/r/c" }, controller.signal, undefined as never, context(),
    )
    setTimeout(() => controller.abort(), 300)
    await expect(run).rejects.toThrow(/batch b4 cancelled/)
    expect(calls()).toContain("cancel batch b4")
  })
})

describe("delegate-status tool", () => {
  test("status lists run states via cue-supervisor status", async () => {
    fakeSupervisor(`echo '${JSON.stringify({ batchId: "b1", runs: [succeeded("20261220-120000-abc123-explore-0")] })}'`)
    const result = await delegateStatusTool().execute("c", { action: "status", batchId: "b1" }, undefined, undefined as never, context())
    expect(calls()).toContain("status batch b1")
    expect((result.content[0] as { text: string }).text).toBe("- 20261220-120000-abc123-explore-0: finished (succeeded)")
  })

  test("result formats responses with the agent from the run id", async () => {
    fakeSupervisor(`echo '${JSON.stringify({ runs: [succeeded("20261220-120000-abc123-explore-0")] })}'`)
    const result = await delegateStatusTool().execute("c", { action: "result", runId: "r" }, undefined, undefined as never, context())
    expect(calls()).toContain("status run r")
    expect((result.content[0] as { text: string }).text).toContain("## explore")
  })

  test("result lists unfinished runs as still running", async () => {
    const running = { runId: "20261220-120000-abc123-builder-1", state: "running", result: null }
    fakeSupervisor(`echo '${JSON.stringify({ runs: [succeeded("20261220-120000-abc123-explore-0"), running] })}'`)
    const result = await delegateStatusTool().execute("c", { action: "result", batchId: "b" }, undefined, undefined as never, context())
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain("## explore")
    expect(text).toContain("Still running, no result yet:\n- 20261220-120000-abc123-builder-1: running")
    expect(text).not.toContain("unknown")
  })

  test("cancel goes through cue-supervisor cancel", async () => {
    fakeSupervisor(`echo '{"cancelled":["r1"]}'`)
    await delegateStatusTool().execute("c", { action: "cancel", batchId: "b1" }, undefined, undefined as never, context())
    expect(calls()).toContain("cancel batch b1")
  })
})
