import { describe, expect, test } from "bun:test"
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent"
import { MESSAGES_SHORTCUT, openMessageReader, registerMessageReader } from "./message-reader"

initTheme("dark", false)

const ENTER = "\r"
const KEYS: Record<string, string> = { "tui.select.cancel": "\x1b" }

function fakeCtx(branch: unknown[]) {
  const notes: string[] = []
  const keys: string[] = []
  const frames: string[][] = []
  const log: string[] = []
  let overlays = 0
  const tui = {
    terminal: { rows: 30 },
    requestRender: () => {},
    showOverlay: () => {
      const n = ++overlays
      log.push(`backdrop ${n} shown`)
      return { hide: () => log.push(`backdrop ${n} hidden`) }
    },
  }
  const theme = { fg: (_c: unknown, s: string) => s, bg: (_c: unknown, s: string) => s, bold: (s: string) => s }
  const kb = { matches: (data: string, id: string) => KEYS[id] === data }
  const ctx = {
    hasUI: true,
    isIdle: () => true,
    sessionManager: { getBranch: () => branch },
    ui: {
      notify: (msg: string) => notes.push(msg),
      custom: async (factory: Function) => {
        let closed = false
        const component = factory(tui, theme, kb, () => {
          closed = true
        })
        frames.push(component.render(100))
        while (!closed && keys.length > 0) {
          component.handleInput(keys.shift()!)
          await new Promise((resolve) => setTimeout(resolve, 0))
          frames.push(component.render(100))
        }
      },
    },
  } as unknown as ExtensionContext
  return { ctx, notes, keys, frames, log }
}

const branch = [
  { type: "message", id: "u1", message: { role: "user", content: "first question" } },
  { type: "message", message: { role: "assistant", content: [{ type: "text", text: "first answer" }] } },
  { type: "message", id: "u2", message: { role: "user", content: "second question" } },
  { type: "message", message: { role: "assistant", content: [{ type: "text", text: "second answer" }] } },
]

const has = (lines: string[], text: string) => lines.some((l) => l.includes(text))

describe("openMessageReader", () => {
  test("notifies when the session has no messages", async () => {
    const { ctx, notes, log } = fakeCtx([])
    await openMessageReader(ctx)
    expect(notes).toEqual(["No messages in the session yet"])
    expect(log).toEqual([])
  })

  test("lists the messages and q closes", async () => {
    const { ctx, keys, frames, log } = fakeCtx(branch)
    keys.push("q")
    await openMessageReader(ctx)
    expect(frames[0]![0]).toContain("messages · 4/4")
    expect(frames[0]!.join("\n")).not.toContain("›")
    expect(has(frames[0]!, "first question")).toBe(true)
    expect(has(frames[0]!, "second answer")).toBe(true)
    expect(log).toEqual(["backdrop 1 shown", "backdrop 1 hidden"])
  })

  test("enter on a user message does nothing", async () => {
    const { ctx, keys, frames } = fakeCtx(branch)
    keys.push("k", ENTER, "q")
    await openMessageReader(ctx)
    expect(frames).toHaveLength(4)
    expect(frames[2]![0]).toContain("messages · 3/4")
  })

  test("enter on an agent message opens the turn reader on its turn", async () => {
    const { ctx, keys, frames, log } = fakeCtx(branch)
    keys.push("g", "j", ENTER, "q")
    await openMessageReader(ctx)
    const reader = frames.at(-1)!
    expect(reader[0]).toContain("turn 1/2")
    expect(has(reader, "first answer")).toBe(true)
    expect(log).toEqual(["backdrop 1 shown", "backdrop 2 shown", "backdrop 1 hidden", "backdrop 2 hidden"])
  })
})

test("a shows every agent message and u only the user messages", async () => {
  const two = [
    ...branch.slice(0, 1),
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "early note" }] } },
    ...branch.slice(1),
  ]
  const { ctx, keys, frames } = fakeCtx(two)
  keys.push("a", "u", "q")
  await openMessageReader(ctx)
  expect(has(frames[0]!, "early note")).toBe(false)
  expect(has(frames[1]!, "early note")).toBe(true)
  expect(frames[2]![0]).toContain("your messages · 2/2")
  expect(has(frames[2]!, "second answer")).toBe(false)
})

describe("registerMessageReader", () => {
  test("registers the command and the shortcut", () => {
    const commands: string[] = []
    const shortcuts: string[] = []
    registerMessageReader({
      registerCommand: (name: string) => commands.push(name),
      registerShortcut: (key: string) => shortcuts.push(key),
    } as unknown as ExtensionAPI)
    expect(commands).toEqual(["cue:messages"])
    expect(shortcuts).toEqual([MESSAGES_SHORTCUT])
  })
})
