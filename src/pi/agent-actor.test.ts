import { expect, test } from "bun:test"
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SESSION_WORKDIR_TYPE } from "./lib/session-workdir"
import { ACTOR_ENV, agentEnv, registerAgentBash, TOOL_CALL_ENV } from "./agent-actor"

function setup(
  env: NodeJS.ProcessEnv = {},
  settings: Record<string, unknown> = {},
  branch: unknown[] = [],
) {
  const tools: ToolDefinition<any>[] = []
  const pi = {
    registerTool: (t: ToolDefinition<any>) => tools.push(t),
    getSettings: () => settings,
  } as unknown as ExtensionAPI
  registerAgentBash(pi, env)
  const ctx = {
    cwd: process.cwd(),
    sessionManager: {
      getSessionId: () => "sess-1",
      getSessionFile: () => undefined,
      getCwd: () => process.cwd(),
      getBranch: () => branch,
    },
  } as unknown as ExtensionToolContext
  const run = async (command: string) => {
    const r = await tools[0]!.execute("call-7", { command }, undefined, undefined, ctx)
    return (r.content[0] as { text: string }).text.trim()
  }
  return { tools, run }
}

test("agentEnv names the agent and the tool call", () => {
  expect(agentEnv("t1")).toEqual({ [ACTOR_ENV]: "agent", [TOOL_CALL_ENV]: "t1" })
})

test("replaces bash and runs commands under the agent tag", async () => {
  const { tools, run } = setup()
  expect(tools.map(t => t.name)).toEqual(["bash"])
  expect(await run(`printf '%s %s %s' "$${ACTOR_ENV}" "$${TOOL_CALL_ENV}" "$PI_SESSION_ID"`))
    .toBe("agent call-7 sess-1")
})

test("drops a tag inherited by the pi process", () => {
  const env: NodeJS.ProcessEnv = { [ACTOR_ENV]: "agent", [TOOL_CALL_ENV]: "parent-call", KEEP: "1" }
  setup(env)
  expect(env).toEqual({ KEEP: "1" })
})

test("keeps the shell command prefix from settings", async () => {
  const { run } = setup({}, { shellCommandPrefix: "PREFIXED=yes" })
  expect(await run(`printf '%s' "$PREFIXED"`)).toBe("yes")
})

test("runs commands in the session workdir", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agent-actor-")))
  const branch = [{ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: dir } }]
  const { run } = setup({}, {}, branch)
  expect(await run(`pwd; printf '%s' "$PWD"`)).toBe(`${dir}\n${dir}`)
  rmSync(dir, { recursive: true })
})
