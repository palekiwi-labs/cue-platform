import { afterEach, describe, expect, test } from "bun:test"
import { setKittyProtocolActive } from "@earendil-works/pi-tui"
import { type ExtensionAPI, type ExtensionContext, initTheme } from "@earendil-works/pi-coding-agent"
import type { SpeakResult } from "../speech"
import { COPY_KEY } from "../turn-reader/reader"
import { mainViewKeys } from "../lib/main-view-keys"
import { type ArtifactWriter, nearestTurn, openTurnReader, resetReaderSpots, setArtifactWriter, setTurnEditor, type TurnEditor, READER_SPEAK_KEY, registerTurnReader } from "./turn-reader"
import { BAR_CURSOR, BLOCK_CURSOR } from "../../lib/tui/cursor-shape"

initTheme("dark", false)

afterEach(resetReaderSpots)

const ESC = "\x1b"
const UP = "\x1b[A"
const DOWN = "\x1b[B"
const KEYS: Record<string, string> = { "tui.select.cancel": ESC, "tui.select.up": UP, "tui.select.down": DOWN }

function fakeCtx(branch: unknown[], idle = true, editorText = "", failSet = false, tagColors = false) {
  const editor = { text: editorText }
  const notes: string[] = []
  const levels: string[] = []
  const events: string[] = []
  const keys: string[] = []
  let rendered: string[] = []
  const frames: string[][] = []
  const written: string[] = []
  let hardware = false
  const tui = {
    terminal: { rows: 30, write: (d: string) => written.push(d) },
    getShowHardwareCursor: () => hardware,
    setShowHardwareCursor: (on: boolean) => { hardware = on },
    requestRender: (force?: boolean) => events.push(force ? "full render" : "render"),
    stop: () => events.push("stop"),
    start: () => events.push("start"),
    showOverlay: () => ({ hide: () => events.push("backdrop hidden") }),
  }
  const theme = { fg: (c: unknown, s: string) => (tagColors ? `<${c}>${s}` : s), bold: (s: string) => s }
  const kb = { matches: (data: string, id: string) => KEYS[id] === data }
  const ctx = {
    hasUI: true,
    isIdle: () => idle,
    sessionManager: { getBranch: () => branch },
    ui: {
      notify: (msg: string, level: string) => {
        notes.push(msg)
        levels.push(level)
      },
      getEditorText: () => editor.text,
      setEditorText: (text: string) => {
        if (failSet) throw new Error("no editor")
        editor.text = text
      },
      custom: async (factory: Function) => {
        let closed = false
        const component = factory(tui, theme, kb, () => {
          events.push("done")
          closed = true
        })
        rendered = component.render(60)
        for (const key of keys) {
          if (closed) break
          component.handleInput(key)
          await new Promise((resolve) => setTimeout(resolve, 0))
          frames.push(component.render(60))
        }
      },
    },
  } as unknown as ExtensionContext
  return { ctx, notes, levels, events, keys, frames, editor, written, hardware: () => hardware, rendered: () => rendered }
}

const turn = [
  { type: "message", message: { role: "user", content: "q" } },
  {
    type: "message",
    message: { role: "assistant", content: [{ type: "toolCall" }, { type: "text", text: "answer" }] },
  },
]

describe("openTurnReader", () => {
  test("notifies instead of opening when the session has no messages", async () => {
    const { ctx, notes, events } = fakeCtx([])
    await openTurnReader(ctx)
    expect(notes).toEqual(["No messages in the session yet"])
    expect(events).toEqual([])
  })

  test("opens on a user message without a reply", async () => {
    const { ctx, notes, rendered } = fakeCtx([turn[0]])
    await openTurnReader(ctx)
    expect(notes).toEqual([])
    expect(rendered()[0]).toContain(" latest turn · no reply text ")
    expect(rendered().some((l) => l.includes("no reply text") && !l.includes("╭"))).toBe(true)
  })

  for (const [name, key] of [["q", "q"], ["escape", ESC]] as const) {
    test(`renders the turn text and closes on ${name}`, async () => {
      const { ctx, events, keys, rendered } = fakeCtx(turn)
      keys.push("j", key)
      await openTurnReader(ctx)
      expect(rendered().some((l) => l.includes("answer"))).toBe(true)
      expect(events).toEqual(["render", "backdrop hidden", "done"])
    })
  }
})

describe("turn reader cursor", () => {
  const own = () => [{ type: "message", id: "cursor", message: { role: "user", content: "cursor" } }, turn[1]]
  test("the comment composer shows the bar while typing", async () => {
    const { ctx, keys, written, hardware } = fakeCtx(own())
    keys.push("c", "x")
    await openTurnReader(ctx)
    expect(written).toEqual([BAR_CURSOR])
    expect(hardware()).toBe(true)
  })

  test("cancelling the comment and closing leaves the block and pi's setting", async () => {
    const { ctx, keys, written, hardware, events } = fakeCtx(own())
    keys.push("c", "x", ESC, "q")
    await openTurnReader(ctx)
    expect(events.at(-1)).toBe("done")
    expect(written).toEqual([BAR_CURSOR, BLOCK_CURSOR])
    expect(hardware()).toBe(false)
  })
})

describe("speaking from the reader", () => {
  function speaker(result: SpeakResult) {
    const requests: (readonly string[])[] = []
    return { requests, request: (texts: readonly string[]) => (requests.push(texts), result) }
  }

  test("with focus off s requests speech of the displayed text and reports it", async () => {
    const { ctx, notes, keys, rendered } = fakeCtx(turn)
    const s = speaker("sent")
    keys.push("f", READER_SPEAK_KEY, "q")
    await openTurnReader(ctx, s)
    expect(s.requests).toEqual([["answer"]])
    expect(notes).toEqual(["Speaking the latest turn"])
    expect(rendered().at(-1)).toContain("s speak")
  })

  test("s speaks the last message, or all after toggling with A", async () => {
    const two = [...turn, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "more" }] } }]
    const last = fakeCtx(two)
    const s1 = speaker("sent")
    last.keys.push("f", READER_SPEAK_KEY, "q")
    await openTurnReader(last.ctx, s1)
    expect(s1.requests).toEqual([["more"]])

    resetReaderSpots()
    const all = fakeCtx(two)
    const s2 = speaker("sent")
    all.keys.push("f", "A", READER_SPEAK_KEY, "q")
    await openTurnReader(all.ctx, s2)
    expect(s2.requests).toEqual([["answer", "more"]])
  })

  test("a refused request is reported", async () => {
    const { ctx, notes, keys } = fakeCtx(turn, false)
    keys.push(READER_SPEAK_KEY, "q")
    await openTurnReader(ctx, speaker("busy"))
    expect(notes).toEqual(["Speech request refused while the agent is running"])
  })

  const chunked = [turn[0], { type: "message", message: { role: "assistant", content: [{ type: "text", text: "one\n\ntwo\n\nthree" }] } }]

  test("in focus mode s speaks only the focused chunk, not its comment", async () => {
    const { ctx, notes, keys, frames } = fakeCtx(chunked)
    const s = speaker("sent")
    keys.push(DOWN, "c", ..."note", "\r", READER_SPEAK_KEY, "f", READER_SPEAK_KEY, "q")
    await openTurnReader(ctx, s)
    expect(s.requests).toEqual([["two"], ["one\n\ntwo\n\nthree"]])
    expect(notes).toEqual(["Speaking the focused chunk", "Speaking the latest turn"])
    expect(frames[0]!.at(-1)).toContain("s speak chunk")
    expect(frames.at(-2)!.at(-1)).not.toContain("s speak chunk")
  })

  test("a refused chunk request is reported, as in a running snapshot", async () => {
    const { ctx, notes, keys, rendered } = fakeCtx([{ ...turn[0]!, id: "refused" }, chunked[1]], false)
    const s = speaker("busy")
    keys.push(READER_SPEAK_KEY, "q")
    await openTurnReader(ctx, s)
    expect(rendered()[0]).toContain("snapshot")
    expect(s.requests).toEqual([["one"]])
    expect(notes).toEqual(["Speech request refused while the agent is running"])
  })

  test("without speech, s does nothing and no hint shows", async () => {
    const { ctx, notes, keys, rendered } = fakeCtx(turn)
    keys.push(READER_SPEAK_KEY, "q")
    await openTurnReader(ctx)
    expect(notes).toEqual([])
    expect(rendered().at(-1)).not.toContain("s speak")
  })
})


describe("chunk focus in the reader", () => {
  test("opens focused on the first chunk; the arrows step and stop at the ends; f toggles focus", async () => {
    const chunked = [
      { type: "message", id: "focus", message: { role: "user", content: "q" } },
      { type: "message", message: { role: "assistant", content: [{ type: "text", text: "one\n\ntwo\n\nthree" }] } },
    ]
    const { ctx, keys, frames, rendered } = fakeCtx(chunked)
    keys.push(DOWN, UP, UP, DOWN, "f", DOWN, "f", "q")
    await openTurnReader(ctx)
    const head = (f: string[]) => /chunk \d\/\d/.exec(f[0]!)?.[0]
    expect(head(rendered())).toBe("chunk 1/3")
    expect(rendered().filter((l) => l.includes("\x1b[2m"))).toHaveLength(2)
    expect(frames.slice(0, 7).map(head)).toEqual([
      "chunk 2/3", "chunk 1/3", "chunk 1/3", "chunk 2/3", undefined, undefined, "chunk 1/3",
    ])
    expect(frames[0]!.filter((l) => l.includes("\x1b[2m"))).toHaveLength(2)
    expect(frames[5]!.some((l) => l.includes("\x1b[2m"))).toBe(false)
  })
})
describe("chunk comments in the reader", () => {
  const ENTER = "\r"
  const chars = (s: string) => [...s]
  let turns = 0
  const commentTurn = (text = "one\n\ntwo") => {
    const id = `turn-${++turns}`
    return [
      { type: "message", id, message: { role: "user", content: "q" } },
      { type: "message", id: `${id}-a`, message: { role: "assistant", content: [{ type: "text", text }] } },
    ]
  }
  const hasLine = (frame: string[] | undefined, s: string) => frame?.some((l) => l.includes(s)) ?? false

  test("enter appends the quoted chunks and comments after the editor text, then closes", async () => {
    const { ctx, keys, editor, notes, events } = fakeCtx(commentTurn(), true, "my draft")
    keys.push("c", ...chars("first"), ENTER, "j", "c", ...chars("second"), ENTER, ENTER)
    await openTurnReader(ctx)
    expect(editor.text).toBe("my draft\n\n> one\n\nfirst\n\n> two\n\nsecond")
    expect(notes).toEqual(["Inserted 2 comments into the editor"])
    expect(events.at(-1)).toBe("done")
  })

  for (const [name, altEnter] of [["tmux csi-u", "\x1b[13;3u"], ["xterm modifyOtherKeys", "\x1b[27;3;13~"]]) {
    test(`alt+enter as ${name} adds a comment newline without cancelling`, async () => {
      const { ctx, keys, editor } = fakeCtx(commentTurn("one"), true)
      keys.push("c", ...chars("ab"), altEnter, ...chars("cd"), ENTER, ENTER)
      await openTurnReader(ctx)
      expect(editor.text).toBe("> one\n\nab\ncd")
    })
  }

  const paste = (s: string) => `\x1b[200~${s}\x1b[201~`

  test("a multi-line paste inserts as text and the reply fences it verbatim", async () => {
    const { ctx, keys, editor } = fakeCtx(commentTurn("one"), true)
    keys.push("c", ...chars("got:"), "\x1b[13;3u", paste("$ ls\r\n# out\r\n* x"), ENTER, ENTER)
    await openTurnReader(ctx)
    expect(editor.text).toBe("> one\n\n```text\ngot:\n$ ls\n# out\n* x\n```")
  })

  test("a paste of over 1000 lines is expanded verbatim into the reply", async () => {
    const starts = ["# heading", "* bullet", "| a | b |", "plain"]
    const lines = Array.from({ length: 1200 }, (_, i) => `${starts[i % starts.length]} ${i}`)
    const { ctx, keys, editor, frames } = fakeCtx(commentTurn("one"), true)
    keys.push("c", paste(lines.join("\n")), ENTER, ENTER)
    await openTurnReader(ctx)
    expect(hasLine(frames[1], "[paste #1 +1200 lines]")).toBe(true)
    expect(editor.text).toBe(`> one\n\n\`\`\`text\n${lines.join("\n")}\n\`\`\``)
  })

  test("comments are visible inline and inserting never sends", async () => {
    const { ctx, keys, frames, editor } = fakeCtx(commentTurn(), true)
    keys.push("c", ...chars("hi"), ENTER, ENTER)
    await openTurnReader(ctx)
    const saved = frames.at(-2)!
    expect(hasLine(saved, "┃ hi")).toBe(true)
    expect(saved[0]).toContain("1 comment")
    expect(editor.text).toBe("> one\n\nhi")
  })

  test("a failed insert keeps the drafts, the editor text and the reader open", async () => {
    const branch = commentTurn()
    const first = fakeCtx(branch, true, "keep", true)
    first.keys.push("c", ...chars("note"), ENTER, ENTER, "q")
    await openTurnReader(first.ctx)
    expect(first.editor.text).toBe("keep")
    expect(first.notes).toEqual(["Could not insert comments (no editor); drafts kept"])
    expect(first.events.filter((e) => e === "done")).toHaveLength(1)
    expect(hasLine(first.frames.at(-2), "┃ note")).toBe(true)

    const retry = fakeCtx(branch, true, "keep")
    retry.keys.push(ENTER)
    await openTurnReader(retry.ctx)
    expect(retry.editor.text).toBe("keep\n\n> one\n\nnote")
  })

  test("enter without saved comments does nothing and keeps the editor text", async () => {
    const { ctx, keys, notes, editor, events } = fakeCtx(commentTurn(), true, "x")
    keys.push(ENTER, "q")
    await openTurnReader(ctx)
    expect(notes).toEqual([])
    expect(editor.text).toBe("x")
    expect(events).toEqual(["render", "backdrop hidden", "done"])
  })

  test("i opens the note composer only on demand; enter appends the note after the comments", async () => {
    const { ctx, keys, editor, notes, frames } = fakeCtx(commentTurn(), true, "draft")
    keys.push("i", ...chars("overall"), ENTER, "c", ...chars("why"), ENTER, ENTER)
    await openTurnReader(ctx)
    expect(frames[0]!.at(-1)).toContain("enter save")
    expect(editor.text).toBe("draft\n\n> one\n\nwhy\n\n---\n\noverall")
    expect(notes).toEqual(["Inserted 1 comment and the note into the editor"])
  })

  test("a note alone is enough to reply", async () => {
    const { ctx, keys, editor, notes, events, rendered } = fakeCtx(commentTurn(), true)
    keys.push("i", ...chars("just this"), ENTER, ENTER)
    await openTurnReader(ctx)
    expect(rendered().at(-1)).not.toContain("enter save")
    expect(editor.text).toBe("just this")
    expect(notes).toEqual(["Inserted the note into the editor"])
    expect(events.at(-1)).toBe("done")
  })

  test("enter in the comment composer saves the comment without inserting", async () => {
    const { ctx, keys, notes, editor, events, frames } = fakeCtx(commentTurn(), true, "draft")
    keys.push("c", ...chars("saved"), ENTER, "q")
    await openTurnReader(ctx)
    expect(editor.text).toBe("draft")
    expect(notes).toEqual([])
    expect(hasLine(frames.at(-2), "┃ saved")).toBe(true)
    expect(frames.at(-2)!.at(-1)).toContain("enter reply")
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("r no longer inserts the comments", async () => {
    const { ctx, keys, notes, editor, events } = fakeCtx(commentTurn(), true, "x")
    keys.push("c", ...chars("kept"), ENTER, "r", "q")
    await openTurnReader(ctx)
    expect(editor.text).toBe("x")
    expect(notes).toEqual([])
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("drafts survive closing and reopening the same turn, not a new turn", async () => {
    const branch = commentTurn()
    const first = fakeCtx(branch)
    first.keys.push("c", ...chars("kept"), ENTER, "q")
    await openTurnReader(first.ctx)
    const again = fakeCtx(branch)
    again.keys.push("q")
    await openTurnReader(again.ctx)
    expect(hasLine(again.rendered(), "┃ kept")).toBe(true)
    const other = fakeCtx(commentTurn())
    other.keys.push("q")
    await openTurnReader(other.ctx)
    expect(hasLine(other.rendered(), "┃ kept")).toBe(false)
  })

  test("reopening the same turn restores the focused chunk, not a new turn", async () => {
    const branch = commentTurn()
    const first = fakeCtx(branch)
    first.keys.push("j", "q")
    await openTurnReader(first.ctx)
    const again = fakeCtx(branch)
    again.keys.push("c", ...chars("x"), ENTER, ENTER)
    await openTurnReader(again.ctx)
    expect(again.editor.text).toBe("> two\n\nx")
    const other = fakeCtx(commentTurn())
    other.keys.push("c", ...chars("x"), ENTER, ENTER)
    await openTurnReader(other.ctx)
    expect(other.editor.text).toBe("> one\n\nx")
  })

  test("esc cancels composing without closing; c resumes the unsaved text", async () => {
    const { ctx, keys, frames, events } = fakeCtx(commentTurn())
    keys.push("c", ...chars("half"), ESC, "c", ENTER, ESC)
    await openTurnReader(ctx)
    const afterCancel = frames[5]!
    expect(afterCancel.at(-1)).not.toContain("esc cancel")
    expect(hasLine(afterCancel, "half")).toBe(false)
    expect(hasLine(frames[6], "half")).toBe(true)
    expect(hasLine(frames[7], "┃ half")).toBe(true)
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("the comment input box is drawn in the border color of the comment markers", async () => {
    const { ctx, keys, frames } = fakeCtx(commentTurn(), true, "", false, true)
    keys.push("c", ESC, "q")
    await openTurnReader(ctx)
    expect(hasLine(frames[0], "<border>───")).toBe(true)
    expect(hasLine(frames[0], "<accent>─")).toBe(false)
  })

  test("keys go to the comment editor while composing", async () => {
    const { ctx, keys, frames, events } = fakeCtx(commentTurn())
    keys.push("c", "q", "a", "r", "d", ENTER, "q")
    await openTurnReader(ctx)
    expect(events.filter((e) => e === "done")).toHaveLength(1)
    expect(frames.at(-2)!.at(-1)).toContain("d delete")
    expect(hasLine(frames.at(-2), "┃ qard")).toBe(true)
  })

  test("d deletes the focused comment", async () => {
    const { ctx, keys, frames } = fakeCtx(commentTurn())
    keys.push("c", ...chars("gone"), ENTER, "d", "q")
    await openTurnReader(ctx)
    expect(hasLine(frames.at(-3), "┃ gone")).toBe(true)
    expect(hasLine(frames.at(-2), "┃ gone")).toBe(false)
  })

  test("a snapshot comment stays on its chunk when the turn has grown, quoting what was read", async () => {
    const [userEntry] = commentTurn()
    const partial = { role: "assistant", content: [{ type: "text", text: "one\n\ntw" }], timestamp: 7 }
    const pi = { on: (name: string, h: Function) => (handlers[name] = h), registerCommand() {}, registerShortcut() {} }
    const handlers: Record<string, Function> = {}
    registerTurnReader(pi as unknown as ExtensionAPI)
    handlers.message_start!({ message: partial })
    const running = fakeCtx([userEntry], false)
    running.keys.push("j", "c", ...chars("early"), ENTER, "q")
    await openTurnReader(running.ctx)
    expect(running.rendered()[0]).toContain("snapshot")
    handlers.agent_end!()

    const done = { type: "message", id: "done", message: { ...partial, content: [{ type: "text", text: "one\n\ntwo\n\nthree" }] } }
    const later = fakeCtx([userEntry, done], true, "")
    later.keys.push(ENTER)
    await openTurnReader(later.ctx)
    expect(hasLine(later.rendered().map((l) => l.replace(/\x1b\[[0-9;]*m/g, "")), "┃ early")).toBe(true)
    expect(later.editor.text).toBe("> tw\n\nearly")
  })
})

describe("heading and comment navigation in the reader", () => {
  afterEach(() => setKittyProtocolActive(false))
  let turns = 0
  const navTurn = (text = "one\n\ntwo\n\nthree\n\nfour") => {
    const id = `nav-${++turns}`
    return [
      { type: "message", id, message: { role: "user", content: "q" } },
      { type: "message", id: `${id}-a`, message: { role: "assistant", content: [{ type: "text", text }] } },
    ]
  }
  const headed = "# A\n\none\n\n## B\n\ntwo\n\n## C"
  const head = (f: string[] | undefined) => /chunk \d\/\d/.exec(f?.[0] ?? "")?.[0]
  const setup = ["j", "c", "x", "\r", "j", "j", "c", "y", "\r"]

  const encodings: [string, string, string, boolean][] = [
    ["xterm", "\x1b[1;5A", "\x1b[1;5B", false],
    ["rxvt", "\x1bOa", "\x1bOb", false],
    ["kitty", "\x1b[1;5A", "\x1b[1;5B", true],
    ["kitty with press event type", "\x1b[1;5:1A", "\x1b[1;5:1B", true],
    ["kitty with caps lock", "\x1b[1;69A", "\x1b[1;69B", true],
  ]
  for (const [name, up, down, kitty] of encodings) {
    test(`ctrl+up and ctrl+down as ${name} jump between headings without wrapping`, async () => {
      setKittyProtocolActive(kitty)
      const { ctx, keys, frames } = fakeCtx(navTurn(headed))
      keys.push(down, down, down, up, up, up, "q")
      await openTurnReader(ctx)
      const jumps = frames.slice(0, 6)
      expect(jumps.map(head)).toEqual(["chunk 3/5", "chunk 5/5", "chunk 5/5", "chunk 3/5", "chunk 1/5", "chunk 1/5"])
      expect(jumps.map((f) => /heading \d\/\d|no \w+ heading/.exec(f.at(-1)!)?.[0])).toEqual([
        "heading 2/3", "heading 3/3", "no next heading", "heading 2/3", "heading 1/3", "no previous heading",
      ])
    })
  }

  test("{ and } jump between commented chunks, wrapping", async () => {
    const { ctx, keys, frames } = fakeCtx(navTurn())
    keys.push(...setup, "{", "{", "}", "q")
    await openTurnReader(ctx)
    const jumps = frames.slice(setup.length, setup.length + 3)
    expect(jumps.map(head)).toEqual(["chunk 2/4", "chunk 4/4", "chunk 2/4"])
    expect(jumps[0]!.at(-1)).toContain(" comment 1/2 · wrapped ")
    expect(jumps[1]!.at(-1)).toContain(" comment 2/2 ")
    expect(jumps[2]!.at(-1)).toContain(" comment 1/2 ")
  })

  test("plain and other modified arrows keep their meaning", async () => {
    const { ctx, keys, frames } = fakeCtx(navTurn())
    keys.push(...setup, UP, DOWN, "\x1b[1;2A", "\x1b[1;3A", "\x1b[1;6A", "q")
    await openTurnReader(ctx)
    const after = frames.slice(setup.length, setup.length + 5)
    expect(after.map(head)).toEqual(["chunk 3/4", "chunk 4/4", "chunk 4/4", "chunk 4/4", "chunk 4/4"])
    expect(after.some((f) => /comment \d\/\d|no comments|heading/.test(f.at(-1)!))).toBe(false)
  })

  test("ctrl+arrows and braces go to the comment editor while composing, not to navigation", async () => {
    const { ctx, keys, frames, events } = fakeCtx(navTurn(headed))
    keys.push("j", "c", "\x1b[1;5A", "\x1b[1;5B", "{", "}", "z", "\r", "q")
    await openTurnReader(ctx)
    const saved = frames.at(-2)!
    expect(head(saved)).toBe("chunk 2/5")
    expect(saved.some((l) => l.includes("┃ {}z"))).toBe(true)
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("with no comments } reports it and keeps the reader open", async () => {
    const { ctx, keys, frames, notes, events } = fakeCtx(navTurn())
    keys.push("{", "j", "q")
    await openTurnReader(ctx)
    expect(head(frames[0])).toBe("chunk 1/4")
    expect(frames[0]!.at(-1)).toContain(" no comments (c comment) ")
    expect(frames[1]!.at(-1)).not.toContain("no comments")
    expect(notes).toEqual([])
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("with focus off } turns focus on at a commented chunk", async () => {
    const { ctx, keys, frames } = fakeCtx(navTurn())
    keys.push(...setup, "f", "{", "q")
    await openTurnReader(ctx)
    expect(head(frames[setup.length])).toBeUndefined()
    expect(head(frames[setup.length + 1])).toBe("chunk 2/4")
  })

  test("n toggles the questions view and flashes without a questions section", async () => {
    const { ctx, keys, frames } = fakeCtx(navTurn("plan\n\n## Questions\n\n1. a?\n2. b?"))
    keys.push("n", "n", "q")
    await openTurnReader(ctx)
    expect(frames[0]![0]).toContain("chunk 1/2")
    expect(frames[0]!.some((l) => l.includes("plan"))).toBe(false)
    expect(frames[0]!.slice(1).some((l) => l.includes("Questions"))).toBe(false)
    expect(frames[1]![0]).toContain("chunk 1/4")
    expect(frames[1]!.some((l) => l.includes("plan"))).toBe(true)
    const none = fakeCtx(navTurn())
    none.keys.push("n", "q")
    await openTurnReader(none.ctx)
    expect(none.frames[0]!.at(-1)).toContain(" no questions ")
  })

  test("without headings ctrl+down reports it and keeps the reader open", async () => {
    const { ctx, keys, frames, events } = fakeCtx(navTurn())
    keys.push("\x1b[1;5B", "q")
    await openTurnReader(ctx)
    expect(head(frames[0])).toBe("chunk 1/4")
    expect(frames[0]!.at(-1)).toContain(" no headings ")
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })
})

describe("editing the turn in the external editor", () => {
  const withEditor = async (ctx: ExtensionContext, edit: TurnEditor) => {
    const previous = setTurnEditor(edit)
    try {
      await openTurnReader(ctx)
    } finally {
      setTurnEditor(previous)
    }
  }
  const CTRL_E = "\x05"
  const twoMessages = (text = "first") => [
    { type: "message", id: `e-${text}`, message: { role: "user", content: "q" } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "second\n\nmore" }] } },
  ]
  const editor = (result: (content: string) => import("../turn-reader/external-editor").EditOutcome) => {
    const seen: string[] = []
    return { seen, edit: async (content: string) => (seen.push(content), result(content)) }
  }

  test("ctrl+e opens the last message, then all messages, with the TUI suspended", async () => {
    const { ctx, keys, events } = fakeCtx(twoMessages())
    const { seen, edit } = editor(() => ({ status: "unchanged" }))
    keys.push(CTRL_E, "A", CTRL_E, "q")
    await withEditor(ctx, edit)
    expect(seen).toEqual(["second\n\nmore", "first\n\n---\n\nsecond\n\nmore"])
    expect(events.filter((e) => e === "stop" || e === "start")).toEqual(["stop", "start", "stop", "start"])
  })

  test("ctrl+e opens a navigated turn", async () => {
    const { ctx, keys } = fakeCtx([...twoMessages("old"), ...twoMessages("new")])
    const { seen, edit } = editor(() => ({ status: "unchanged" }))
    keys.push("\x1b[D", "A", CTRL_E, "q")
    await withEditor(ctx, edit)
    expect(seen).toEqual(["old\n\n---\n\nsecond\n\nmore"])
  })

  test("saving appends the text to the input draft and closes the reader", async () => {
    const { ctx, keys, events, editor: input, notes } = fakeCtx(twoMessages(), true, "draft")
    keys.push(CTRL_E, "j")
    await withEditor(ctx, editor(() => ({ status: "saved", text: "edited" })).edit)
    expect(input.text).toBe("draft\n\nedited")
    expect(events.filter((e) => e === "done")).toHaveLength(1)
    expect(events.slice(events.indexOf("done"))).toEqual(["done", "full render"])
    expect(notes).toEqual(["Inserted the edited turn into the editor"])
  })

  test("no changes or a failed edit keep the reader open where it was", async () => {
    const unchanged = fakeCtx(twoMessages(), true, "draft")
    unchanged.keys.push("j", CTRL_E, "q")
    await withEditor(unchanged.ctx, editor(() => ({ status: "unchanged" })).edit)
    expect(unchanged.frames[1]![0]).toContain("chunk 2/2")
    expect(unchanged.frames[1]!.at(-1)).toContain(" no changes ")
    expect(unchanged.editor.text).toBe("draft")
    expect(unchanged.events.filter((e) => e === "done")).toHaveLength(1)

    const failed = fakeCtx(twoMessages())
    failed.keys.push(CTRL_E, "q")
    await withEditor(failed.ctx, async () => {
      throw new Error("no tty")
    })
    expect(failed.frames[0]!.at(-1)).toContain(" edit failed ")
    expect(failed.notes).toEqual(["Could not edit the turn: no tty"])
    expect(failed.levels).toEqual(["error"])
    expect(failed.events.filter((e) => e === "stop" || e === "start")).toEqual(["stop", "start"])
  })
})

describe("copying from the reader", () => {
  const chunked = [turn[0], { type: "message", message: { role: "assistant", content: [{ type: "text", text: "one\n\ntwo\n\nthree" }] } }]
  function clipboard(error?: Error) {
    const copied: string[] = []
    const copy = async (text: string) => {
      if (error) throw error
      copied.push(text)
    }
    return { copied, copy }
  }

  test("y copies the focused chunk's source, not its comment, and keeps the reader open", async () => {
    const { ctx, keys, notes, events } = fakeCtx(chunked)
    const c = clipboard()
    keys.push("j", "c", ..."note", "\r", COPY_KEY, "j", COPY_KEY, "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual(["two", "three"])
    expect(notes).toEqual(["Copied the focused chunk", "Copied the focused chunk"])
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("y copies a code block chunk without its fences", async () => {
    const text = "Run:\n\n```\nbun run context --latest\n```"
    const { ctx, keys } = fakeCtx([turn[0], { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }])
    const c = clipboard()
    keys.push(COPY_KEY, "j", COPY_KEY, "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual(["Run:", "bun run context --latest"])
  })

  test("y copies the command of a tight heading, fence and sentence without its fences", async () => {
    const text = "## Deploy\n```bash\ngcloud run deploy api --region europe-west1\n```\nThen check the logs."
    const { ctx, keys } = fakeCtx([turn[0], { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }])
    const c = clipboard()
    keys.push("j", COPY_KEY, "j", COPY_KEY, "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual(["gcloud run deploy api --region europe-west1", "Then check the logs."])
  })

  test("y copies a list item that is only inline code without its marker", async () => {
    const text = "Check:\n- `git status`\n- `git log`"
    const { ctx, keys } = fakeCtx([turn[0], { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } }])
    const c = clipboard()
    keys.push("j", COPY_KEY, "j", COPY_KEY, "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual(["git status", "git log"])
  })

  test("y does nothing with focus off", async () => {
    const { ctx, keys, notes, frames } = fakeCtx(chunked)
    const c = clipboard()
    keys.push("f", COPY_KEY, "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual([])
    expect(notes).toEqual([])
    expect(frames[1]!.at(-1)).not.toContain(`${COPY_KEY} copy`)
  })

  test("a failed copy is reported as an error with its reason; the reader stays open", async () => {
    const { ctx, keys, notes, levels, events } = fakeCtx(chunked)
    keys.push(COPY_KEY, "q")
    await openTurnReader(ctx, undefined, clipboard(new Error("Clipboard unavailable")).copy)
    expect(notes).toEqual(["Could not copy the focused chunk: Clipboard unavailable"])
    expect(levels).toEqual(["error"])
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("a copy flashes copied in the footer until the next key restores the hints", async () => {
    const { ctx, keys, frames, events } = fakeCtx(chunked)
    const c = clipboard()
    keys.push(COPY_KEY, "j", COPY_KEY, "f", "q")
    await openTurnReader(ctx, undefined, c.copy)
    const foot = frames.map((f) => f.at(-1)!)
    expect(foot[0]).toContain(" copied ")
    expect(foot[0]).not.toContain(`${COPY_KEY} copy`)
    expect(foot[1]).not.toContain("copied")
    expect(foot[1]).toContain("f unfocus")
    expect(foot[2]).toContain(" copied ")
    expect(foot[3]).not.toContain("copied")
    expect(foot[3]).toContain("f focus")
    expect(c.copied).toEqual(["one", "two"])
    expect(events.filter((e) => e === "render")).toHaveLength(keys.length - 1 + 2)
  })

  test("a failed copy flashes its reason until the next key", async () => {
    const { ctx, keys, frames } = fakeCtx(chunked)
    keys.push(COPY_KEY, "j", "q")
    await openTurnReader(ctx, undefined, clipboard(new Error("Clipboard unavailable")).copy)
    expect(frames[0]!.at(-1)).toContain(" copy failed: Clipboard unavailable ")
    expect(frames[1]!.at(-1)).not.toContain("copy failed")
    expect(frames[1]!.at(-1)).toContain("f unfocus")
  })

  test("y types into the comment editor while composing", async () => {
    const { ctx, keys, frames } = fakeCtx(chunked)
    const c = clipboard()
    keys.push("c", COPY_KEY, "\r", "q")
    await openTurnReader(ctx, undefined, c.copy)
    expect(c.copied).toEqual([])
    expect(frames.at(-2)!.some((l) => l.includes("┃ y"))).toBe(true)
  })
})

describe("turn navigation in the reader", () => {
  const LEFT = "\x1b[D"
  const RIGHT = "\x1b[C"
  const ENTER = "\r"
  let runs = 0
  const say = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] })
  const branch = () => {
    const id = `walk-${++runs}`
    return [
      { type: "message", id: `${id}-1`, message: { role: "user", content: "q1" } },
      { type: "message", message: say("first one\n\nfirst two") },
      { type: "message", id: `${id}-2`, message: { role: "user", content: "q2" } },
      { type: "message", message: { role: "assistant", content: [{ type: "toolCall" }] } },
      { type: "message", id: `${id}-3`, message: { role: "user", content: "q3" } },
      { type: "message", message: say("third a") },
      { type: "message", message: say("third b") },
    ]
  }
  const head = (f: string[] | undefined) => f?.[0] ?? ""
  const foot = (f: string[] | undefined) => f?.at(-1) ?? ""
  const hasLine = (f: string[] | undefined, s: string) => f?.some((l) => l.includes(s)) ?? false

  test("opens on the latest turn; left and right step through every turn, stopping at either end", async () => {
    const { ctx, keys, frames, rendered, events } = fakeCtx(branch())
    keys.push(LEFT, LEFT, LEFT, RIGHT, RIGHT, RIGHT, "q")
    await openTurnReader(ctx)
    expect(head(rendered())).toContain(" latest turn 3/3 · last of 2 messages ")
    expect(hasLine(rendered(), "third b")).toBe(true)
    expect(foot(rendered())).toContain("←→ turn")
    expect(head(frames[0])).toContain(" turn 2/3 · no reply text ")
    expect(head(frames[1])).toContain(" turn 1/3 · 1 message · chunk 1/2 ")
    expect(hasLine(frames[1], "first one")).toBe(true)
    expect(foot(frames[2])).toContain(" already at the first turn ")
    expect(head(frames[3])).toContain(" turn 2/3 ")
    expect(head(frames[4])).toContain(" latest turn 3/3 ")
    expect(foot(frames[5])).toContain(" already at the latest turn ")
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("the last or all messages mode is kept across turns", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("A", LEFT, LEFT, RIGHT, RIGHT, "q")
    await openTurnReader(ctx)
    expect(head(frames[0])).toContain("all 2 messages")
    expect(head(frames[2])).toContain("1 message")
    expect(head(frames[4])).toContain("all 2 messages")
  })

  test("comments stay with their turn across navigation and reopening", async () => {
    const b = branch()
    const { ctx, keys, frames } = fakeCtx(b)
    keys.push("c", "n", ENTER, LEFT, LEFT, "c", "o", ENTER, RIGHT, RIGHT, "q")
    await openTurnReader(ctx)
    expect(head(frames[4])).toContain(" turn 1/3 ")
    expect(head(frames[4])).not.toContain("comment")
    expect(hasLine(frames[4], "┃ n")).toBe(false)
    expect(hasLine(frames[7], "┃ o")).toBe(true)
    expect(head(frames[9])).toContain(" latest turn 3/3 · last of 2 messages · chunk 1/1 · 1 c")
    expect(hasLine(frames[9], "┃ n")).toBe(true)
    expect(hasLine(frames[9], "┃ o")).toBe(false)

    const again = fakeCtx(b)
    again.keys.push(LEFT, LEFT, "q")
    await openTurnReader(again.ctx)
    expect(hasLine(again.rendered(), "┃ n")).toBe(true)
    expect(hasLine(again.frames[1], "┃ o")).toBe(true)
  })

  test("enter inserts only the displayed turn's comments, keeping the other turn's drafts", async () => {
    const b = branch()
    const first = fakeCtx(b, true, "draft")
    first.keys.push("c", "n", ENTER, LEFT, LEFT, "c", "o", ENTER, ENTER)
    await openTurnReader(first.ctx)
    expect(first.editor.text).toBe("draft\n\n> first one\n\no")
    expect(first.events.at(-1)).toBe("done")

    const again = fakeCtx(b, true, "")
    again.keys.push(ENTER)
    await openTurnReader(again.ctx)
    expect(again.editor.text).toBe("> third b\n\nn")
  })

  test("left and right go to the comment editor while composing", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("c", "b", LEFT, "a", RIGHT, "c", ENTER, "q")
    await openTurnReader(ctx)
    const saved = frames.at(-2)!
    expect(head(saved)).toContain(" latest turn 3/3 ")
    expect(hasLine(saved, "┃ abc")).toBe(true)
  })

  test("while running only the latest turn is marked as a snapshot", async () => {
    const { ctx, keys, frames, rendered } = fakeCtx(branch().slice(0, 6), false)
    keys.push(LEFT, RIGHT, "q")
    await openTurnReader(ctx)
    expect(head(rendered())).toContain("snapshot")
    expect(head(frames[0])).not.toContain("snapshot")
    expect(head(frames[1])).toContain("snapshot")
  })

  test("the streaming message belongs to the latest turn, and earlier turns stay reachable", async () => {
    const pi = { on: (name: string, h: Function) => (handlers[name] = h), registerCommand() {}, registerShortcut() {} }
    const handlers: Record<string, Function> = {}
    registerTurnReader(pi as unknown as ExtensionAPI)
    const b = branch().slice(0, 5)
    handlers.message_start!({ message: { ...say("streaming"), timestamp: 42 } })
    const { ctx, keys, frames, rendered } = fakeCtx(b, false)
    keys.push(LEFT, LEFT, "q")
    await openTurnReader(ctx)
    handlers.agent_end!()
    expect(head(rendered())).toContain(" latest turn 3/3 · 1 message · chunk 1/1 · snapshot ")
    expect(hasLine(rendered(), "streaming")).toBe(true)
    expect(hasLine(frames[1], "first one")).toBe(true)
  })

  test("without text in the latest turn the reader still opens on it", async () => {
    const { ctx, notes, rendered } = fakeCtx(branch().slice(0, 5))
    await openTurnReader(ctx)
    expect(notes).toEqual([])
    expect(head(rendered())).toContain(" latest turn 3/3 · no reply text ")
    expect(hasLine(rendered(), "first one")).toBe(false)
  })

  test("tab switches to the user message and back, keeping each view's place", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("f", "\t", "\t", "q")
    await openTurnReader(ctx)
    expect(foot(frames[0])).toContain("tab you")
    expect(head(frames[1])).toContain(" latest turn 3/3 · your message ")
    expect(hasLine(frames[1], "q3")).toBe(true)
    expect(hasLine(frames[1], "third b")).toBe(false)
    expect(foot(frames[1])).toContain("tab agent")
    expect(head(frames[2])).toContain(" latest turn 3/3 · last of 2 messages ")
    expect(head(frames[2])).not.toContain("chunk")
  })

  test("the user view is kept across turns and shows a turn without a reply", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("\t", LEFT, LEFT, "\t", "q")
    await openTurnReader(ctx)
    expect(head(frames[1])).toContain(" turn 2/3 · your message ")
    expect(hasLine(frames[1], "q2")).toBe(true)
    expect(hasLine(frames[2], "q1")).toBe(true)
    expect(hasLine(frames[3], "first one")).toBe(true)
  })

  test("the user view is read-only: no comments, note, reply, artifact, A, n or speech", async () => {
    const { ctx, keys, frames, editor, events } = fakeCtx(branch(), true, "draft")
    const requests: (readonly string[])[] = []
    keys.push("\t", "c", "x", "i", "a", "A", "n", "d", READER_SPEAK_KEY, "\r", "q")
    await openTurnReader(ctx, { request: (t: readonly string[]) => (requests.push(t), "sent" as SpeakResult) })
    const user = frames.slice(1, -1)
    expect(user.every((f) => head(f).includes("your message"))).toBe(true)
    expect(user.some((f) => hasLine(f, "┃") || hasLine(f, "artifact type"))).toBe(false)
    for (const hint of ["c comment", "i note", "a artifact", "A all", "s speak", "enter reply"]) {
      expect(foot(frames[0])).not.toContain(hint)
    }
    expect(requests).toEqual([])
    expect(editor.text).toBe("draft")
    expect(events.filter((e) => e === "done")).toHaveLength(1)
  })

  test("comments on the agent view survive a trip through the user view", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("c", "n", ENTER, "\t", "\t", "q")
    await openTurnReader(ctx)
    expect(head(frames[3])).not.toContain("comment")
    expect(hasLine(frames[4], "┃ n")).toBe(true)
  })

  test("tab goes to the comment editor while composing", async () => {
    const { ctx, keys, frames } = fakeCtx(branch())
    keys.push("c", "\t", ENTER, "q")
    await openTurnReader(ctx)
    expect(head(frames[1])).not.toContain("your message")
  })

  test("s on an earlier turn speaks it with focus off", async () => {
    const { ctx, keys, notes } = fakeCtx(branch())
    const requests: (readonly string[])[] = []
    keys.push(LEFT, LEFT, "f", READER_SPEAK_KEY, "q")
    await openTurnReader(ctx, { request: (t: readonly string[]) => (requests.push(t), "sent" as SpeakResult) })
    expect(requests).toEqual([["first one\n\nfirst two"]])
    expect(notes).toEqual(["Speaking the turn"])
  })
})

describe("registerTurnReader", () => {
  test("registers the read command and the t main view key, no chord", () => {
    const commands: string[] = []
    const shortcuts: string[] = []
    const pi = {
      on: () => {},
      registerCommand: (name: string) => commands.push(name),
      registerShortcut: (key: string) => shortcuts.push(key),
    } as unknown as ExtensionAPI
    registerTurnReader(pi)
    expect(commands).toEqual(["cue:read"])
    expect(shortcuts).toEqual([])
    expect(mainViewKeys().get("t")?.label).toBe("turn reader")
  })
})

describe("nearestTurn", () => {
  const all = [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }]
  test("finds the turn, else the nearest earlier one, else the last", () => {
    const turns = [{ key: "a" }, { key: "c" }]
    expect(nearestTurn(turns, all, "c")).toBe(1)
    expect(nearestTurn(turns, all, "b")).toBe(0)
    expect(nearestTurn(turns, all, "d")).toBe(1)
    expect(nearestTurn(turns, all, "zz")).toBe(1)
    expect(nearestTurn(turns, all)).toBe(1)
    expect(nearestTurn([{ key: "c" }], all, "a")).toBe(0)
  })
})

describe("artifact comments from the reader", () => {
  const ENTER = "\r"
  let n = 0
  const linked = (text = "one\n\ntwo") => [
    { type: "custom", customType: "cue-context", data: { address: "o/r/ctx" } },
    { type: "message", id: `art-${++n}`, message: { role: "user", content: "q" } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text }] } },
  ]
  const run = async (ctx: ExtensionContext, body: string | undefined, writer?: ArtifactWriter) => {
    const edits: (string | undefined)[] = []
    const writes: unknown[][] = []
    const prevEdit = setTurnEditor(async (_c, name) => {
      edits.push(name)
      return body === undefined ? { status: "unchanged" } : { status: "saved", text: body }
    })
    const prevWrite = setArtifactWriter(writer ?? (async (...args) => (writes.push(args), { address: `o/r/ctx/tmp/x/${args[3]}` })))
    try {
      await openTurnReader(ctx)
    } finally {
      setTurnEditor(prevEdit)
      setArtifactWriter(prevWrite)
    }
    return { edits, writes }
  }

  test("a picks tmp, names the file, edits it and comments the address on the chunk", async () => {
    const { ctx, keys, frames, editor } = fakeCtx(linked(), true, "")
    keys.push("a", ENTER, ..."out.json", ENTER, ENTER)
    const { edits, writes } = await run(ctx, "{\"k\": 1}")
    expect(edits).toEqual(["out.json"])
    expect(writes).toEqual([[ctx.cwd, "o/r/ctx", "tmp", "out.json", "{\"k\": 1}"]])
    expect(frames.some((f) => f.some((l) => l.includes("created o/r/ctx/tmp/x/out.json")))).toBe(true)
    expect(editor.text).toBe("> one\n\no/r/ctx/tmp/x/out.json")
  })

  test("right picks the next type and markdown names get .md", async () => {
    const { ctx, keys } = fakeCtx(linked())
    keys.push("a", "\x1b[C", ENTER, ..."My Note", ENTER, "q")
    const { writes } = await run(ctx, "body")
    expect(writes.map((w) => [w[2], w[3]])).toEqual([["note", "my-note.md"]])
  })

  test("left wraps to the last type and h steps back", async () => {
    const { ctx, keys } = fakeCtx(linked())
    keys.push("a", "\x1b[D", "h", ENTER, ..."p", ENTER, "q")
    const { writes } = await run(ctx, "body")
    expect(writes.map((w) => w[2])).toEqual(["plan"])
  })

  test("the address is appended to an existing comment", async () => {
    const { ctx, keys, editor } = fakeCtx(linked())
    keys.push("c", ..."see", ENTER, "a", ENTER, ..."o.txt", ENTER, ENTER)
    await run(ctx, "out")
    expect(editor.text).toBe("> one\n\nsee\n\no/r/ctx/tmp/x/o.txt")
  })

  test("an unchanged edit creates nothing", async () => {
    const { ctx, keys, frames } = fakeCtx(linked())
    keys.push("a", ENTER, ..."o.txt", ENTER, "q")
    const { writes } = await run(ctx, undefined)
    expect(writes).toEqual([])
    expect(frames.some((f) => f.at(-1)!.includes("empty, nothing created"))).toBe(true)
  })

  test("a failed create is reported and leaves no comment", async () => {
    const { ctx, keys, notes, frames } = fakeCtx(linked())
    keys.push("a", ENTER, ..."o.txt", ENTER, "q")
    await run(ctx, "out", async () => ({ error: "boom" }))
    expect(notes).toEqual(["Could not create the artifact: boom"])
    expect(frames.at(-2)![0]).not.toContain("comment")
  })

  test("without a linked context a flashes and opens no prompt", async () => {
    const { ctx, keys, frames } = fakeCtx(linked().slice(1))
    keys.push("a", "q")
    const { edits } = await run(ctx, "out")
    expect(frames[0]!.at(-1)).toContain(" no linked cue context ")
    expect(edits).toEqual([])
  })

  test("esc steps back from the name to the type, then closes the prompt", async () => {
    const { ctx, keys, frames, events } = fakeCtx(linked())
    keys.push("a", ENTER, ESC, ESC, "q")
    const { edits } = await run(ctx, "out")
    expect(frames[1]!.some((l) => l.includes("tmp name:"))).toBe(true)
    expect(frames[2]!.some((l) => l.includes("artifact type:"))).toBe(true)
    expect(frames[3]!.some((l) => l.includes("artifact type:"))).toBe(false)
    expect(events.filter((e) => e === "done")).toHaveLength(1)
    expect(edits).toEqual([])
  })
})
