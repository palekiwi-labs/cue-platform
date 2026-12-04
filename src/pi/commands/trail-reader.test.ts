import { afterEach, describe, expect, test } from "bun:test"
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent"
import { openTrail, registerTrailReader } from "./trail-reader"
import { setReaderTab } from "./turn-reader"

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
  const log: string[] = []
  let overlays = 0
  const tui = {
    terminal: { rows: 30 },
    requestRender: () => events.push("render"),
    showOverlay: () => {
      const n = ++overlays
      log.push(`backdrop ${n} shown`)
      return {
        hide: () => {
          events.push("backdrop hidden")
          log.push(`backdrop ${n} hidden`)
        },
      }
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
      getEditorText: () => "",
      setEditorText: () => {},
      custom: async (factory: Function) => {
        let closed = false
        const component = factory(tui, theme, kb, () => {
          events.push("done")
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
  const copy = async (text: string) => void copied.push(text)
  return { ctx, notes, events, keys, copied, frames, copy, log }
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
const ENTER = "\r"
const TAB = "\t"

function run(b: unknown[]) {
  const f = fakeCtx(b)
  registerTrailReader({ registerCommand() {} } as unknown as ExtensionAPI, undefined, f.copy)
  return f
}

describe("openTrail", () => {
  afterEach(() => setReaderTab(undefined))

  test("notifies when the session has no tool calls", async () => {
    const { ctx, notes, events } = run(branch.slice(0, 1))
    await openTrail(ctx)
    expect(notes).toEqual(["No tool calls in the session yet"])
    expect(events).toEqual([])
  })

  test("opens on the last turn with calls, with counts and one line per call", async () => {
    const { ctx, keys, frames, events } = run(branch)
    keys.push("q")
    await openTrail(ctx)
    const first = frames[0]!
    expect(first[0]).toContain("trail · turn 2/2 · 2 calls")
    expect(has(first, "bash 2 · failed 1")).toBe(true)
    expect(has(first, "bash git status")).toBe(true)
    expect(has(first, "clean")).toBe(false)
    expect(events.slice(-2)).toEqual(["backdrop hidden", "done"])
  })

  test("y copies the highlighted call, starting on the first call", async () => {
    const { ctx, keys, copied } = run(branch)
    keys.push("y", "j", "y", "q")
    await openTrail(ctx)
    expect(copied).toEqual(["git status", "false"])
  })

  test("e lists only the failed calls, and the browser and the way back keep the filter", async () => {
    const { ctx, keys, frames, copied } = run(branch)
    keys.push("e", "y", ENTER, "q", "e", "q")
    await openTrail(ctx)
    const filtered = frames[1]!
    expect(filtered[0]).toContain("1 failed of 2 calls")
    expect(has(filtered, "bash git status")).toBe(false)
    expect(copied).toEqual(["false"])
    expect(frames.find((f) => f[0]!.includes("trail browser"))![0]).toContain("1 failed of 2 calls")
    const [back, toggled] = [frames.at(-3)!, frames.at(-2)!]
    expect(back[0]).toContain("trail · turn 2/2 · 1 failed of 2 calls")
    expect(toggled[0]).toContain("trail · turn 2/2 · 2 calls")
    expect(has(toggled, "bash git status")).toBe(true)
  })

  test("left goes to the earlier turn", async () => {
    const { ctx, keys, frames } = run(branch)
    keys.push(LEFT, LEFT, "q")
    await openTrail(ctx)
    expect(frames[1]![0]).toContain("turn 1/2")
    expect(has(frames[1]!, "read old.ts")).toBe(true)
    expect(has(frames[1]!, "read 1")).toBe(true)
    expect(has(frames[2]!, "already at the first turn")).toBe(true)
  })

  test("enter opens the browser on the highlighted call and q returns to the trail", async () => {
    const { ctx, keys, frames } = run(branch)
    keys.push(ENTER, "Y", "q", "q")
    await openTrail(ctx)
    const browser = frames.find((f) => f[0]!.includes("trail browser"))!
    expect(has(browser, "clean")).toBe(true)
    expect(frames.at(-1)![0]).toContain("trail · turn 2/2")
  })

  test("tab opens the turn reader on the same turn", async () => {
    const withText = [...branch.slice(0, 2), { type: "message", message: { role: "assistant", content: [{ type: "text", text: "said one" }] } }, ...branch.slice(2)]
    const { ctx, keys, frames, log } = run(withText)
    keys.push(LEFT, TAB, "q")
    await openTrail(ctx)
    expect(has(frames.at(-1)!, "said one")).toBe(true)
    expect(log.filter((e) => e.startsWith("backdrop"))).toEqual([
      "backdrop 1 shown",
      "backdrop 2 shown",
      "backdrop 1 hidden",
      "backdrop 2 hidden",
    ])
  })

  test("the backdrop stays up while switching views", async () => {
    const { ctx, keys, log } = run(branch)
    keys.push(ENTER, "q", "q")
    await openTrail(ctx)
    expect(log.filter((e) => e.startsWith("backdrop"))).toEqual([
      "backdrop 1 shown",
      "backdrop 2 shown",
      "backdrop 1 hidden",
      "backdrop 2 hidden",
    ])
  })
})
