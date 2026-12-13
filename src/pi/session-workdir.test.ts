import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { SESSION_WORKDIR_TYPE, WORKDIR_NOTICE_TYPE } from "./lib/session-workdir"
import { registerSessionWorkdir } from "./session-workdir"

type Handler = (event: any, ctx: any) => Promise<any>

let root: string
let branch: any[]
let handlers: Record<string, Handler[]>
let tools: ToolDefinition<any>[]
let sent: any[]
let ctx: any

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "session-workdir-")))
  branch = []
  handlers = {}
  tools = []
  sent = []
  const pi = {
    registerTool: (t: ToolDefinition<any>) => tools.push(t),
    on: (name: string, h: Handler) => (handlers[name] ??= []).push(h),
    appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
    sendMessage: (m: any) => {
      sent.push(m)
      branch.push({ type: "custom_message", ...m })
    },
  } as unknown as ExtensionAPI
  registerSessionWorkdir(pi)
  ctx = { cwd: root, sessionManager: { getCwd: () => root, getBranch: () => branch } }
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const fire = (name: string, event: any = {}) => Promise.all(handlers[name]!.map((h) => h(event, ctx)))
const workdir = (path: string) => tools[0]!.execute("t", { path }, undefined, undefined, ctx)

test("workdir records a directory relative to the current one", async () => {
  mkdirSync(join(root, "b"))
  await workdir("b")
  expect(branch.at(-1)).toEqual({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: join(root, "b") } })
  await workdir("..")
  expect(branch.at(-1).data.path).toBe(root)
})

test("workdir refuses a non-directory", async () => {
  await expect(workdir("nope")).rejects.toThrow("not a directory")
  expect(branch).toEqual([])
})

test("relative file tool paths resolve against the workdir", async () => {
  branch.push({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: "/tmp" } })
  const read = { toolName: "read", input: { path: "x.txt" } }
  const abs = { toolName: "write", input: { path: "/etc/y" } }
  const other = { toolName: "bash", input: { path: "z" } }
  await fire("tool_call", read)
  await fire("tool_call", abs)
  await fire("tool_call", other)
  expect(read.input.path).toBe("/tmp/x.txt")
  expect(abs.input.path).toBe("/etc/y")
  expect(other.input.path).toBe("z")
})

test("system prompt cwd names the workdir", async () => {
  branch.push({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: "/tmp" } })
  const [r] = await fire("before_agent_start", {
    systemPrompt: `x\n<cwd>\n${root}\n</cwd>`,
    systemPromptOptions: { cwd: root },
  })
  expect(r.systemPrompt).toContain("<cwd>\n/tmp\n</cwd>")
})

test("a vanished workdir is announced once", async () => {
  branch.push({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: join(root, "gone") } })
  await fire("session_start")
  await fire("session_tree")
  expect(sent.length).toBe(1)
  expect(sent[0].customType).toBe(WORKDIR_NOTICE_TYPE)
  expect(sent[0].content).toContain(join(root, "gone"))
})

test("search tools without a path search the workdir", async () => {
  branch.push({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path: "/tmp" } })
  const grep = { toolName: "grep", input: { pattern: "x" } as any }
  const ls = { toolName: "ls", input: { path: "" } }
  const read = { toolName: "read", input: {} as any }
  await fire("tool_call", grep)
  await fire("tool_call", ls)
  await fire("tool_call", read)
  expect(grep.input.path).toBe("/tmp")
  expect(ls.input.path).toBe("/tmp")
  expect(read.input.path).toBeUndefined()
})

test("a workdir vanishing mid-session is announced once at the next turn", async () => {
  const dir = join(root, "w")
  mkdirSync(dir)
  await workdir("w")
  const start = { systemPrompt: `<cwd>\n${root}\n</cwd>`, systemPromptOptions: { cwd: root } }
  await fire("before_agent_start", start)
  expect(sent).toEqual([])
  rmSync(dir, { recursive: true })
  await fire("before_agent_start", start)
  await fire("before_agent_start", start)
  expect(sent.length).toBe(1)
  expect(sent[0].customType).toBe(WORKDIR_NOTICE_TYPE)
})

test("workdir runs sequentially so sibling calls see the new directory", () => {
  expect(tools[0]!.executionMode).toBe("sequential")
})
