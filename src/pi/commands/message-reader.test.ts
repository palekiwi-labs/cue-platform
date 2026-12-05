import { describe, expect, test } from "bun:test"
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent"
import { MESSAGES_SHORTCUT, openMessageReader, registerMessageReader } from "./message-reader"

initTheme("dark", false)

const ENTER = "\r"
const LEFT = "\x1b[D"
const RIGHT = "\x1b[C"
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

  test("shows the latest turn and q closes", async () => {
    const { ctx, keys, frames, log } = fakeCtx(branch)
    keys.push("q")
    await openMessageReader(ctx)
    expect(frames[0]![0]).toContain("messages · latest turn 2/2")
    expect(has(frames[0]!, "second question")).toBe(true)
    expect(has(frames[0]!, "second answer")).toBe(true)
    expect(has(frames[0]!, "first question")).toBe(false)
    expect(log).toEqual(["backdrop 1 shown", "backdrop 1 hidden"])
  })

  test("left and right page between turns", async () => {
    const { ctx, keys, frames } = fakeCtx(branch)
    keys.push(LEFT, RIGHT, "q")
    await openMessageReader(ctx)
    expect(frames[1]![0]).toContain("messages · turn 1/2")
    expect(has(frames[1]!, "first answer")).toBe(true)
    expect(frames[2]![0]).toContain("latest turn 2/2")
  })

  test("a shows every agent message of the turn", async () => {
    const two = [
      ...branch.slice(0, 1),
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "early note" }] } },
      ...branch.slice(1),
    ]
    const { ctx, keys, frames } = fakeCtx(two)
    keys.push(LEFT, "a", "q")
    await openMessageReader(ctx)
    expect(has(frames[1]!, "early note")).toBe(false)
    expect(has(frames[2]!, "early note")).toBe(true)
  })

  test("enter opens the turn reader on the shown turn", async () => {
    const { ctx, keys, frames, log } = fakeCtx(branch)
    keys.push(LEFT, ENTER, "q")
    await openMessageReader(ctx)
    const reader = frames.at(-1)!
    expect(reader[0]).toContain("turn 1/2")
    expect(has(reader, "first answer")).toBe(true)
    expect(log).toEqual(["backdrop 1 shown", "backdrop 2 shown", "backdrop 1 hidden", "backdrop 2 hidden"])
  })

  test("enter on a turn without reply text stays open", async () => {
    const { ctx, keys, frames } = fakeCtx([...branch, { type: "message", id: "u3", message: { role: "user", content: "third" } }])
    keys.push(ENTER, "q")
    await openMessageReader(ctx)
    expect(has(frames[1]!, "no reply text to read in this turn")).toBe(true)
  })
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
