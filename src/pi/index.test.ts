import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent"
import cuePlugins from "./index"

interface ExecCall {
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
}

function unwrapEnv(command: string, args: string[]): Pick<ExecCall, "command" | "args" | "env"> {
  if (command !== "env") return { command, args }
  const i = args.findIndex((a) => !a.includes("="))
  const env = Object.fromEntries(args.slice(0, i).map((a) => a.split("=", 2) as [string, string]))
  return { command: args[i]!, args: args.slice(i + 1), env }
}

interface ExecResult {
  stdout: string
  stderr: string
  code: number
}

type ExecHandler = (call: ExecCall) => ExecResult

const ok = (stdout = "ok"): ExecResult => ({ stdout, stderr: "", code: 0 })

/**
 * Minimal ExtensionAPI mock capturing registrations and exec calls. exec
 * dispatches through a handler so multi-command tools (save-branch-diff)
 * can answer git and cue invocations differently.
 */
function makeMockPi(handler: ExecHandler = () => ok()) {
  const tools: ToolDefinition<any>[] = []
  const commands: string[] = []
  const execCalls: ExecCall[] = []

  const pi = {
    registerTool: (t: ToolDefinition<any>) => tools.push(t),
    registerShortcut: () => {},
    registerFlag: () => {},
    registerMessageRenderer: () => {},
    registerCommand: (name: string) => commands.push(name),
    sendUserMessage: (_content: string) => {},
    on: () => {},
    exec: async (command: string, args: string[], options?: { cwd?: string }) => {
      const call = { ...unwrapEnv(command, args), cwd: options?.cwd }
      execCalls.push(call)
      return { ...handler(call), killed: false }
    },
  } as unknown as ExtensionAPI

  return { pi, tools, commands, execCalls }
}

function fakeCtx(usage?: { tokens: number | null } | null): ExtensionToolContext {
  return {
    cwd: "/work",
    sessionManager: { getSessionId: () => "test-session" },
    ...(usage === null
      ? {}
      : { getContextUsage: () => usage }),
  } as unknown as ExtensionToolContext
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ExtensionToolContext = fakeCtx(),
): Promise<{ execCalls: ExecCall[]; result: any }> {
  const { pi, tools, execCalls } = makeMockPi()
  cuePlugins(pi)
  const t = tools.find((x) => x.name === name)!
  const result = await t.execute("id", args as any, undefined, undefined, ctx)
  return { execCalls, result }
}

describe("cuePlugins registration", () => {
  let saved: string | undefined

  beforeEach(() => {
    saved = process.env["CUE_DELEGATE_BACKEND"]
    process.env["CUE_DELEGATE_BACKEND"] = "supervisor"
  })

  afterEach(() => {
    if (saved !== undefined) process.env["CUE_DELEGATE_BACKEND"] = saved
    else delete process.env["CUE_DELEGATE_BACKEND"]
  })

  test("registers the cue tools, recall and delegate", () => {
    const { pi, tools } = makeMockPi()
    cuePlugins(pi)
    expect(tools.map((t) => t.name).sort()).toEqual([
      "bash",
      "cue-context-explore",
      "cue-context-usage",
      "cue-handover",
      "cue-session-link",
      "cue-session-task",
      "delegate",
      "delegate-status",
      "save-branch-diff",
      "workdir",
    ])
  })
})

describe("save-branch-diff", () => {
  function gitPi(overrides: Record<string, ExecResult> = {}) {
    return (call: ExecCall): ExecResult => {
      const key = `${call.command} ${call.args[0]} ${call.args[1] ?? ""}`.trim()
      if (key in overrides) return overrides[key]!
      if (call.command === "git" && call.args[0] === "branch") return ok("feat/x\n")
      if (call.command === "git" && call.args[0] === "config") return ok("master\n")
      if (call.command === "git" && call.args[0] === "symbolic-ref") return ok("origin/master\n")
      if (call.command === "git" && call.args[0] === "rev-parse") return ok("abc1234\n")
      if (call.command === "git" && call.args[0] === "diff") return ok("diff --git a/f\n")
      return ok()
    }
  }

  test("diffs against the configured base and saves a tmp artifact named for the branch", async () => {
    const { pi, tools, execCalls } = makeMockPi(gitPi())
    cuePlugins(pi)
    const t = tools.find((x) => x.name === "save-branch-diff")!
    const result = await t.execute("id", { context: "ctx" } as any, undefined, undefined, fakeCtx())
    const gitCalls = execCalls.filter((c) => c.command === "git").map((c) => c.args[0])
    expect(gitCalls).toEqual(["branch", "config", "symbolic-ref", "rev-parse", "diff"])

    const cueCall = execCalls.find((c) => c.command === "cue")!
    expect(cueCall.args[0]).toBe("add")
    expect(cueCall.args).toContain("--context")
    expect(cueCall.args[cueCall.args.indexOf("--context") + 1]).toBe("ctx")
    expect(cueCall.args[cueCall.args.indexOf("--type") + 1]).toBe("tmp")
    expect(cueCall.args[cueCall.args.indexOf("--file") + 1]).toMatch(/\.diff$/)
    expect(cueCall.args[cueCall.args.length - 1]).toBe("feat-x.diff")
    expect(cueCall.cwd).toBe("/work")
    expect(result.details).toEqual({ status: "success", branch: "feat/x", base: "master", commit: "abc1234" })
  })

  test("empty diff reports no_changes without invoking cue", async () => {
    const { pi, tools, execCalls } = makeMockPi(
      gitPi({ "git diff master...HEAD": { stdout: "", stderr: "", code: 0 } }),
    )
    cuePlugins(pi)
    const t = tools.find((x) => x.name === "save-branch-diff")!
    const result: any = await t.execute("id", { context: "ctx" } as any, undefined, undefined, fakeCtx())
    expect(execCalls.find((c) => c.command === "cue")).toBeUndefined()
    expect(result.details.status).toBe("no_changes")
    expect(result.content[0].text).toContain("No diff between master and abc1234")
  })

  test("git diff failure surfaces stderr", async () => {
    const { pi, tools } = makeMockPi(
      gitPi({ "git diff master...HEAD": { stdout: "", stderr: "unknown revision", code: 128 } }),
    )
    cuePlugins(pi)
    const t = tools.find((x) => x.name === "save-branch-diff")!
    await expect(
      t.execute("id", { context: "ctx" } as any, undefined, undefined, fakeCtx()),
    ).rejects.toThrow(/unknown revision/)
  })
})

describe("cue-context-usage", () => {
  test("reports saturation from ctx.getContextUsage", async () => {
    const { result } = await runTool(
      "cue-context-usage",
      {},
      fakeCtx({ tokens: 90_000 }),
    )
    expect(result.content[0].text).toContain("Level: NOMINAL")
    expect(result.details.tokens).toBe(90_000)
    expect(result.details.soft_limit).toBe(100_000)
  })

  test("unknown tokens report unavailable", async () => {
    const { result } = await runTool(
      "cue-context-usage",
      {},
      fakeCtx({ tokens: null }),
    )
    expect(result.content[0].text).toContain("unavailable")
    expect(result.details.available).toBe(false)
  })

  test("missing getContextUsage reports unavailable", async () => {
    const { result } = await runTool("cue-context-usage", {}, fakeCtx(null))
    expect(result.content[0].text).toContain("unavailable")
  })
})
