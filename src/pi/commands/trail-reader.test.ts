import { describe, expect, test } from "bun:test"
import { type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent"
import { openTrailReader } from "./trail-reader"

initTheme("dark", false)

const ESC = "\x1b"
const LEFT = "\x1b[D"
const KEYS: Record<string, string> = { "tui.select.cancel": ESC }

function fakeCtx(branch: unknown[]) {
  const notes: string[] = []
  const events: string[] = []
  const keys: string[] = []
  const copied: string[] = []
  const frames: string[][] = []
  const tui = {
    terminal: { rows: 30 },
    requestRender: () => events.push("render"),
    showOverlay: () => ({ hide: () => events.push("backdrop hidden") }),
  }
  const theme = { fg: (_c: unknown, s: string) => s, bold: (s: string) => s }
  const kb = { matches: (data: string, id: string) => KEYS[id] === data }
  const ctx = {
    hasUI: true,
    sessionManager: { getBranch: () => branch },
    ui: {
      notify: (msg: string) => notes.push(msg),
      custom: async (factory: Function) => {
        let closed = false
        const component = factory(tui, theme, kb, () => {
          events.push("done")
          closed = true
        })
        frames.push(component.render(100))
        for (const key of keys) {
          if (closed) break
          component.handleInput(key)
          await new Promise((resolve) => setTimeout(resolve, 0))
          frames.push(component.render(100))
        }
      },
    },
  } as unknown as ExtensionContext
  const copy = async (text: string) => void copied.push(text)
  return { ctx, notes, events, keys, copied, frames, copy }
}

const branch = [
  { type: "message", id: "u1", message: { role: "user", content: "q1" } },
  { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "a", name: "read", arguments: { path: "old.ts" } }] } },
  { type: "message", message: { role: "toolResult", toolCallId: "a", content: [{ type: "text", text: "old" }], isError: false } },
  { type: "message", id: "u2", message: { role: "user", content: "q2" } },
  {
    type: "message",
    message: {
      role: "assistant",
      content: [
        { type: "toolCall", id: "b", name: "bash", arguments: { command: "git status" } },
        { type: "toolCall", id: "c", name: "bash", arguments: { command: "false" } },
      ],
    },
  },
  { type: "message", message: { role: "toolResult", toolCallId: "b", content: [{ type: "text", text: "clean" }], isError: false } },
  { type: "message", message: { role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "boom" }], isError: true } },
  { type: "message", id: "u3", message: { role: "user", content: "q3" } },
]

const has = (lines: string[], text: string) => lines.some((l) => l.includes(text))

describe("openTrailReader", () => {
  test("notifies when the session has no tool calls", async () => {
    const { ctx, notes, events } = fakeCtx(branch.slice(0, 1))
    await openTrailReader(ctx)
    expect(notes).toEqual(["No tool calls in the session yet"])
    expect(events).toEqual([])
  })

  test("opens on the last turn with calls, even when the latest turn has none", async () => {
    const { ctx, keys, frames, events } = fakeCtx(branch)
    keys.push("q")
    await openTrailReader(ctx)
    expect(frames[0]![0]).toContain("trail · turn 2/2 · 2 calls")
    expect(has(frames[0]!, "git status")).toBe(true)
    expect(has(frames[0]!, "clean")).toBe(true)
    expect(events.slice(-2)).toEqual(["backdrop hidden", "done"])
  })

  test("y and Y copy the selected call and its output", async () => {
    const { ctx, keys, copied, copy } = fakeCtx(branch)
    keys.push("j", "y", "Y", "q")
    await openTrailReader(ctx, copy)
    expect(copied).toEqual(["false", "boom"])
  })

  test("e shows failed calls only", async () => {
    const { ctx, keys, frames } = fakeCtx(branch)
    keys.push("e", "q")
    await openTrailReader(ctx)
    expect(frames[1]![0]).toContain("1 failed of 2 calls")
    expect(has(frames[1]!, "boom")).toBe(true)
    expect(has(frames[1]!, "clean")).toBe(false)
  })

  test("left goes to the earlier turn", async () => {
    const { ctx, keys, frames } = fakeCtx(branch)
    keys.push(LEFT, LEFT, "q")
    await openTrailReader(ctx)
    expect(frames[1]![0]).toContain("turn 1/2")
    expect(has(frames[1]!, "old.ts")).toBe(true)
    expect(has(frames[2]!, "already at the first turn")).toBe(true)
  })
})
