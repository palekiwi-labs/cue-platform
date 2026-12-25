import { afterEach, describe, expect, test } from "bun:test"
import type { MarkdownTheme } from "@earendil-works/pi-tui"
import { branchTurns, latestTurnTexts } from "./latest-turn"
import { Editor, Input, setKittyProtocolActive, visibleWidth } from "@earendil-works/pi-tui"
import { TurnComments } from "./comments"
import { anchorlessTheme, COPY_KEY, faint, FOCUS_KEY, MODE_KEY, readerHeight, readerWidth, TEXT_WIDTH, TOP_KEY, TurnReader } from "./reader"

const user = (text: string) => ({ type: "message", message: { role: "user", content: text } })
const assistant = (timestamp: number, ...parts: { type: string; text?: string }[]) => ({
  type: "message",
  message: { role: "assistant", content: parts, timestamp },
})
const toolResult = () => ({ type: "message", message: { role: "toolResult", content: [{ type: "text", text: "out" }] } })
const text = (t: string) => ({ type: "text", text: t })

describe("latestTurnTexts", () => {
  test("keeps each assistant message after the latest user message, text only", () => {
    const texts = latestTurnTexts([
      user("first"),
      assistant(1, text("old")),
      user("second"),
      assistant(2, { type: "thinking", thinking: "hmm" } as never, text("one")),
      assistant(3, { type: "toolCall" }),
      toolResult(),
      assistant(4, text("two"), { type: "toolCall" }, text("three")),
      { type: "custom", message: undefined },
    ])
    expect(texts).toEqual(["one", "two\n\nthree"])
  })

  test("is empty without a user message or assistant text", () => {
    expect(latestTurnTexts([assistant(1, text("x"))])).toEqual([])
    expect(latestTurnTexts([user("q"), assistant(1, { type: "toolCall" })])).toEqual([])
  })

  test("adds the streaming message unless the branch already holds it", () => {
    const branch = [user("q"), assistant(1, text("done"))]
    const live = { role: "assistant", content: [text("partial")], timestamp: 2 }
    expect(latestTurnTexts(branch, live)).toEqual(["done", "partial"])
    expect(latestTurnTexts(branch, { ...live, timestamp: 1 })).toEqual(["done"])
  })
})

describe("branchTurns", () => {
  test("splits the branch into user turns, oldest first, keyed by entry id, timestamp or position", () => {
    const turns = branchTurns([
      assistant(0, text("before any user")),
      { ...user("a"), id: "u1" },
      assistant(1, text("one")),
      toolResult(),
      assistant(2, text("two")),
      { type: "message", message: { role: "user", content: "b", timestamp: 5 } },
      assistant(3, { type: "toolCall" }),
      user("c"),
      assistant(4, text("three")),
    ])
    expect(turns).toEqual([
      { key: "u1", prompt: "a", texts: ["one", "two"], latest: false },
      { key: "t5", prompt: "b", texts: [], latest: false },
      { key: "#7", prompt: "c", texts: ["three"], latest: true },
    ])
  })

  test("adds the streaming message to the last turn only", () => {
    const live = { role: "assistant", content: [text("partial")], timestamp: 9 }
    const turns = branchTurns([user("a"), assistant(1, text("old")), user("b")], live)
    expect(turns.map((t) => t.texts)).toEqual([["old"], ["partial"]])
    expect(branchTurns([assistant(1, text("x"))], live)).toEqual([])
  })
})

const plain = { fg: (_c: unknown, s: string) => s, bold: (s: string) => s }
const id = (s: string) => s
const md: MarkdownTheme = {
  heading: id, link: id, linkUrl: id, code: id, codeBlock: id, codeBlockBorder: id, quote: id,
  quoteBorder: id, hr: id, listBullet: id, bold: id, italic: id, strikethrough: id, underline: id,
}

describe("TurnReader", () => {
  test("width targets the text width and is capped to the terminal", () => {
    expect(readerWidth(200)).toBe(TEXT_WIDTH + 6)
    expect(readerWidth(50)).toBe(50)
  })

  test("shows the last message by default, sized to content", () => {
    const reader = new TurnReader(plain, md, ["# Title\n\nbody", "second"], () => 40)
    const lines = reader.render(60)
    expect(lines[0]).toStartWith("╭─ latest turn · last of 2 messages · chunk 1/1 ")
    expect(lines.slice(1, -1).map((l) => l.slice(1, -1).trim())).toEqual(["", "second", ""])
    expect(lines.at(-1)).toContain(`${MODE_KEY} all · ${FOCUS_KEY} unfocus`)
    expect(reader.shown()).toEqual(["second"])
    expect(lines.every((l) => l.length === 60)).toBe(true)
  })

  test("toggles to all messages as markdown, separated by a rule, and back", () => {
    const reader = new TurnReader(plain, md, ["# Title\n\nbody", "second"], () => 40)
    reader.toggleFocus()
    reader.toggle()
    const lines = reader.render(40)
    expect(lines[0]).toStartWith("╭─ latest turn · all 2 messages ")
    expect(lines.slice(1, -1).map((l) => l.slice(1, -1).trim())).toEqual([
      "", "Title", "", "body", "", "---", "", "second", "",
    ])
    expect(lines.at(-1)).toContain(`${MODE_KEY} last · ${FOCUS_KEY} focus · esc close`)
    expect(reader.shown()).toEqual(["# Title\n\nbody", "second"])
    reader.toggle()
    expect(reader.render(40)[0]).toContain("last of 2 messages")
  })

  test("draws the frame in the muted border color", () => {
    const tagged = { fg: (c: string, s: string) => `<${c}>${s}`, bold: (s: string) => s }
    const lines = new TurnReader(tagged, md, ["text"], () => 40).render(40)
    expect(lines[0]).toStartWith("<borderMuted>╭─")
    expect(lines[1]).toStartWith("<borderMuted>│")
    expect(lines.join("")).not.toContain("<border>")
  })

  test("a single message has no mode toggle", () => {
    const reader = new TurnReader(plain, md, ["only"], () => 40)
    reader.toggle()
    const lines = reader.render(40)
    expect(lines[0]).toStartWith("╭─ latest turn · 1 message ")
    expect(lines.at(-1)).not.toContain(`${MODE_KEY} all`)
    expect(reader.shown()).toEqual(["only"])
  })

  test("hints the speak key only when speech is available", () => {
    expect(new TurnReader(plain, md, ["text"], () => 40, false, true).render(60).at(-1)).toContain("s speak chunk · f unfocus")
    expect(new TurnReader(plain, md, ["text"], () => 40).render(40).at(-1)).not.toContain("s speak")
  })

  test("wraps prose to the inner width", () => {
    const reader = new TurnReader(plain, md, ["word ".repeat(30).trim()], () => 40)
    const body = reader.render(26).slice(2, -2)
    expect(body.length).toBeGreaterThan(1)
    expect(body.every((l) => l.length === 26)).toBe(true)
  })

  test("scrolls by line, page, top and bottom within the viewport", () => {
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n\n")
    const reader = new TurnReader(plain, md, [lines], () => 16, true)
    reader.toggleFocus()
    const view = () => reader.render(40)
    expect(reader.viewport()).toBe(8)
    expect(view()).toHaveLength(12)
    expect(view()[0]).toContain("snapshot")
    expect(view()[2]).toContain("line 1")
    expect(view().at(-1)).toContain("1-8/59")
    reader.scroll(2)
    expect(view()[2]).toContain("line 2")
    reader.page(1)
    expect(view().at(-1)).toContain("10-17/59")
    reader.bottom()
    expect(view()[9]).toContain("line 30")
    expect(view().at(-1)).toContain("52-59/59")
    reader.scroll(5)
    expect(view().at(-1)).toContain("52-59/59")
    reader.top()
    reader.scroll(-3)
    expect(view().at(-1)).toContain("1-8/59")
  })

  test("height is capped at three quarters of the terminal", () => {
    expect(readerHeight(40)).toBe(30)
    expect(readerHeight(41)).toBe(30)
    const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n\n")
    expect(new TurnReader(plain, md, [long], () => 40).render(40)).toHaveLength(30)
  })

  test("small terminals drop the padding rows but keep borders and a body row", () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n\n")
    const at = (rows: number) => new TurnReader(plain, md, [long], () => rows).render(40)
    expect(readerHeight(6)).toBe(4)
    expect(at(6)).toHaveLength(4)
    expect(at(6)[1]).toContain("line 0")
    expect(at(8)).toHaveLength(6)
    expect(at(8)[1].trim()).toBe("│" + " ".repeat(38) + "│")
    for (const rows of [1, 3, 4, 5]) {
      const lines = at(rows)
      expect(lines).toHaveLength(3)
      expect(lines[1]).toContain("line 0")
    }
  })
})

describe("TurnReader chunk focus", () => {
  const SGR = /\x1b\[[0-9;]*m/g
  const text = (l: string) => l.replace(SGR, "").slice(1, -1).trim()
  const isFaint = (l: string) => l.includes("\x1b[2m")
  const body = (lines: string[]) => lines.slice(2, -2)
  const focusedText = (lines: string[]) => body(lines).filter((l) => text(l) !== "" && !isFaint(l)).map(text)
  const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n\n")

  test("faint keeps the attribute across nested styles", () => {
    expect(faint("\x1b[1mA\x1b[22mB")).toBe("\x1b[2m\x1b[1m\x1b[2mA\x1b[22m\x1b[2mB\x1b[22m")
  })

  test("starts focused on the first chunk with the view at the top", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const lines = reader.render(60)
    expect(reader.focused()).toBe(true)
    expect(lines[0]).toContain("chunk 1/30")
    expect(focusedText(lines)).toEqual(["line 1"])
    expect(text(body(lines)[0]!)).toBe("line 1")
    expect(lines.at(-1)).toContain("1-8/59")
    expect(lines.at(-1)).toContain(`${FOCUS_KEY} unfocus`)
  })

  test("f clears focus with nothing dimmed, f again focuses the first chunk", () => {
    const reader = new TurnReader(plain, md, ["# Title\nintro\n\nsecond\n\nthird"], () => 40)
    reader.render(60)
    reader.toggleFocus()
    const off = reader.render(60)
    expect(reader.focused()).toBe(false)
    expect(off.some(isFaint)).toBe(false)
    expect(off[0]).not.toContain("chunk")
    expect(off.at(-1)).toContain(`tab you · ${FOCUS_KEY} focus · ctrl+↑↓ heading · esc close`)
    reader.toggleFocus()
    const lines = reader.render(60)
    expect(lines[0]).toContain("latest turn · 1 message · chunk 1/3")
    expect(focusedText(lines)).toEqual(["Title", "intro"])
    expect(body(lines).filter(isFaint).map(text)).toEqual(["second", "third"])
    expect(reader.render(80).at(-1)).toContain(`${FOCUS_KEY} unfocus · ${COPY_KEY} copy · c comment · ↑↓ chunk · ${TOP_KEY} top · ctrl+↑↓ heading · esc`)
    reader.toggleFocus()
    expect(reader.render(60).some(isFaint)).toBe(false)
  })

  test("a wrapped chunk is focused on every line", () => {
    const long = "word ".repeat(30).trim()
    const reader = new TurnReader(plain, md, [`${long}\n\nafter`], () => 40)
    const lines = reader.render(26)
    const focused = focusedText(lines)
    expect(focused.length).toBeGreaterThan(1)
    expect(focused.join(" ")).toBe(long)
    expect(body(lines).filter(isFaint).map(text)).toEqual(["after"])
  })

  test("arrows step chunks and scroll the focused chunk into view", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    for (let i = 0; i < 5; i++) reader.move(1)
    expect(view()[0]).toContain("chunk 6/30")
    expect(focusedText(view())).toEqual(["line 6"])
    expect(text(body(view()).at(-1)!)).toBe("line 6")
    expect(view().at(-1)).toContain("4-11/59")
    for (let i = 0; i < 4; i++) reader.move(-1)
    expect(text(body(view())[0]!)).toBe("line 2")
    reader.move(-1)
    expect(view()[0]).toContain("chunk 1/30")
    expect(view().at(-1)).toContain("1-8/59")
  })

  test("stepping stops at either end with a flash and keeps the view", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    reader.move(-1)
    expect(view()[0]).toContain("chunk 1/30")
    expect(view().at(-1)).toContain("already at the first chunk")
    reader.clearFlash()
    expect(view().at(-1)).toContain("1-8/59")
    reader.bottom()
    reader.move(1)
    expect(view()[0]).toContain("chunk 30/30")
    expect(view().at(-1)).toContain("already at the last chunk")
    reader.clearFlash()
    expect(view().at(-1)).toContain("52-59/59")
  })

  test("t scrolls the focused chunk to the top of the view", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    for (let i = 0; i < 5; i++) reader.move(1)
    expect(text(body(view()).at(-1)!)).toBe("line 6")
    reader.chunkToTop()
    expect(text(body(view())[0]!)).toBe("line 6")
    expect(view()[0]).toContain("chunk 6/30")
    expect(view().at(-1)).toContain("11-18/59")
    reader.move(1)
    expect(text(body(view())[0]!)).toBe("line 6")
    expect(view()[0]).toContain("chunk 7/30")
  })

  test("t near the end scrolls past the end, padding the view with blank rows", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    reader.bottom()
    reader.move(-1)
    reader.chunkToTop()
    expect(text(body(view())[0]!)).toBe("line 29")
    expect(view()).toHaveLength(12)
    expect(view().at(-1)).toContain("57-59/59")
    reader.scroll(-1)
    expect(view().at(-1)).toContain("56-59/59")
    reader.bottom()
    expect(view().at(-1)).toContain("52-59/59")
    expect(view()).toHaveLength(12)
  })

  test("t works when the whole turn fits and shows its hint", () => {
    const reader = new TurnReader(plain, md, ["one\n\ntwo\n\nthree"], () => 40)
    reader.render(80)
    expect(reader.render(80).at(-1)).toContain("t top")
    reader.move(1)
    reader.chunkToTop()
    const lines = reader.render(80)
    expect(text(body(lines)[0]!)).toBe("two")
    reader.top()
    expect(text(body(reader.render(80))[0]!)).toBe("one")
  })

  test("t does nothing with focus off", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    reader.render(60)
    reader.toggleFocus()
    reader.scroll(3)
    reader.chunkToTop()
    expect(reader.render(60).at(-1)).toContain("4-11/59")
  })

  test("a single chunk stays focused when stepping either way", () => {
    const reader = new TurnReader(plain, md, ["only"], () => 40)
    reader.render(60)
    reader.move(1)
    expect(reader.render(60)[0]).toContain("chunk 1/1")
    reader.move(-1)
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 1/1")
    expect(focusedText(lines)).toEqual(["only"])
  })

  test("without chunks focus mode shows no chunk and offers no chunk keys", () => {
    const reader = new TurnReader(plain, md, ["[a]: http://x"], () => 40)
    const lines = reader.render(60)
    expect(reader.focused()).toBe(true)
    expect(lines[0]).not.toContain("chunk")
    expect(lines.at(-1)).toContain(`${FOCUS_KEY} unfocus`)
    expect(lines.at(-1)).not.toContain("comment")
    expect(lines.at(-1)).not.toContain("chunk")
    expect(lines.at(-1)).not.toContain(`${COPY_KEY} copy`)
    reader.move(1)
    reader.move(-1)
    expect(reader.render(60)).toEqual(lines)
    expect(reader.focusedSource()).toBeUndefined()
    expect(reader.spoken()).toEqual([])
  })

  test("outside focus mode the arrows scroll by line", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    reader.render(60)
    reader.toggleFocus()
    reader.move(1)
    reader.move(1)
    expect(reader.render(60).at(-1)).toContain("3-10/59")
  })

  test("paging hands focus to a chunk in view once the focused one leaves it", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    reader.page(1)
    expect(view().at(-1)).toContain("8-15/59")
    expect(view()[0]).toContain("chunk 5/30")
    expect(focusedText(view())).toEqual(["line 5"])
    reader.page(1)
    expect(view().at(-1)).toContain("15-22/59")
    expect(view()[0]).toContain("chunk 8/30")
    reader.page(-1)
    expect(view().at(-1)).toContain("8-15/59")
    expect(view()[0]).toContain("chunk 8/30")
    reader.page(-1)
    expect(view().at(-1)).toContain("1-8/59")
    expect(view()[0]).toContain("chunk 4/30")
    reader.move(1)
    expect(view()[0]).toContain("chunk 5/30")
    expect(view().at(-1)).toContain("2-9/59")
  })

  test("paging keeps focus on a tall chunk while part of it is in view", () => {
    const tall = Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n")
    const reader = new TurnReader(plain, md, ["intro\n\n```\n" + tall + "\n```\n\nend"], () => 16)
    reader.render(60)
    reader.move(1)
    expect(reader.render(60)[0]).toContain("chunk 2/3")
    reader.page(1)
    expect(reader.render(60)[0]).toContain("chunk 2/3")
  })

  test("g and G focus the first and last chunk", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    reader.bottom()
    expect(view().at(-1)).toContain("52-59/59")
    expect(view()[0]).toContain("chunk 30/30")
    expect(focusedText(view())).toEqual(["line 30"])
    reader.move(-1)
    expect(view()[0]).toContain("chunk 29/30")
    expect(view().at(-1)).toContain("52-59/59")
    reader.top()
    expect(view().at(-1)).toContain("1-8/59")
    expect(view()[0]).toContain("chunk 1/30")
    reader.move(1)
    expect(view()[0]).toContain("chunk 2/30")
    expect(view().at(-1)).toContain("1-8/59")
  })

  test("with focus off g, G and paging only scroll", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    const view = () => reader.render(60)
    view()
    reader.toggleFocus()
    reader.bottom()
    reader.page(-1)
    expect(reader.focused()).toBe(false)
    expect(view()[0]).not.toContain("chunk")
    expect(view().some(isFaint)).toBe(false)
    expect(view().at(-1)).toContain("45-52/59")
    reader.top()
    expect(reader.focused()).toBe(false)
    expect(view().at(-1)).toContain("1-8/59")
  })

  test("turning focus on picks the first chunk in view", () => {
    const reader = new TurnReader(plain, md, [paragraphs(30)], () => 16)
    reader.render(60)
    reader.toggleFocus()
    reader.scroll(5)
    reader.toggleFocus()
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 4/30")
    expect(lines.at(-1)).toContain("6-13/59")
  })

  test("a chunk taller than the viewport is aligned to its top", () => {
    const tall = Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n")
    const reader = new TurnReader(plain, md, ["intro\n\n```\n" + tall + "\n```\n\nend"], () => 16)
    reader.render(60)
    reader.move(1)
    const lines = reader.render(60)
    expect(text(body(lines)[0]!)).toBe("```")
    expect(body(lines).some(isFaint)).toBe(false)
  })

  test("a fenced block with blank lines is a single chunk", () => {
    const reader = new TurnReader(plain, md, ["```\na\n\nb\n```\n\nafter"], () => 40)
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 1/2")
    expect(focusedText(lines)).toEqual(["```", "a", "b", "```"])
  })

  test("list numbering and continuation indent survive chunking", () => {
    const reader = new TurnReader(plain, md, ["1. Step\n\n   More\n\n2. Next"], () => 40)
    reader.toggleFocus()
    const rows = body(reader.render(60)).map((l) => l.slice(3, -3).trimEnd())
    expect(rows).toEqual(["1. Step", "", "   More", "", "2. Next"])
  })

  test("each item of a tight ordered list is a chunk that keeps its number", () => {
    const list = Array.from({ length: 10 }, (_, i) => `${i + 1}. item ${i + 1}`).join("\n")
    const reader = new TurnReader(plain, md, [list], () => 40)
    reader.render(60)
    for (let i = 0; i < 6; i++) reader.move(1)
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 7/10")
    expect(focusedText(lines)).toEqual(["7. item 7"])
    expect(reader.focusedSource()).toBe("7. item 7")
  })

  test("a fence inside a list item renders indented as list content", () => {
    const reader = new TurnReader(plain, md, ["1. Run:\n   ```sh\n   ls\n   ```\n2. Next"], () => 40)
    reader.render(60)
    reader.move(1)
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 2/3")
    expect(body(lines).filter((l) => !isFaint(l) && text(l) !== "").map((l) => l.slice(3, -3).trimEnd())).toEqual([
      "   ```sh", "     ls", "   ```",
    ])
    expect(reader.focusedSource()).toBe("```sh\nls\n```")
  })

  test("chunks run across messages and the rule is dimmed", () => {
    const reader = new TurnReader(plain, md, ["a1\n\na2", "b1"], () => 40)
    reader.toggle()
    reader.render(60)
    reader.move(1)
    reader.move(1)
    const lines = reader.render(60)
    expect(lines[0]).toContain("chunk 3/3")
    expect(focusedText(lines)).toEqual(["b1"])
    expect(body(lines).filter(isFaint).map(text)).toEqual(["a1", "a2", "---"])
    reader.toggle()
    expect(reader.render(60)[0]).toContain("chunk 1/1")
  })

  test("the all/last toggle keeps focus and returns to the first chunk at the top", () => {
    const reader = new TurnReader(plain, md, [paragraphs(20), paragraphs(3)], () => 16)
    reader.toggle()
    reader.render(60)
    reader.bottom()
    expect(reader.render(60)[0]).toContain("chunk 23/23")
    reader.toggle()
    const last = reader.render(60)
    expect(last[0]).toContain("last of 2 messages · chunk 1/3")
    expect(focusedText(last)).toEqual(["line 1"])
    reader.bottom()
    reader.toggle()
    const all = reader.render(86)
    expect(all[0]).toContain("all 2 messages · chunk 1/23")
    expect(text(body(all)[0]!)).toBe("line 1")
    expect(all.at(-1)).toContain("1-8/")
  })
})

describe("TurnReader chunk comments", () => {
  const SGR = /\x1b\[[0-9;]*m|\x1b_pi:c\x07/g
  const strip = (l: string) => l.replace(SGR, "")
  const fakeTui = { terminal: { rows: 40 }, requestRender: () => {} }
  const editor = () => new Editor(fakeTui as never, { borderColor: id, selectList: {} as never })
  const type = (reader: TurnReader, s: string) => {
    for (const ch of s) reader.composeInput(ch)
  }
  const open = (messages: string[], comments = new TurnComments(), rows = 40) => {
    const reader = new TurnReader(plain, md, messages, () => rows, false, false, comments)
    reader.render(60)
    return reader
  }

  test("composing and the artifact filename step count as typing; the type step does not", () => {
    const reader = open(["one"], new TurnComments())
    expect(reader.typing()).toBe(false)
    reader.artifact(new Input())
    expect(reader.typing()).toBe(false)
    reader.promptInput("\r")
    expect(reader.typing()).toBe(true)
    reader.promptInput("\x1b")
    reader.promptInput("\x1b")
    reader.comment(editor())
    expect(reader.typing()).toBe(true)
    reader.cancelComment()
    expect(reader.typing()).toBe(false)
  })

  describe("alt+enter inserts a newline in every terminal encoding", () => {
    afterEach(() => setKittyProtocolActive(false))
    const variants: [string, string, boolean][] = [
      ["legacy ESC CR", "\x1b\r", false],
      ["legacy ESC CR under the kitty protocol", "\x1b\r", true],
      ["kitty / tmux csi-u", "\x1b[13;3u", false],
      ["kitty / tmux csi-u under the kitty protocol", "\x1b[13;3u", true],
      ["kitty csi-u with press event type", "\x1b[13;3:1u", true],
      ["xterm modifyOtherKeys", "\x1b[27;3;13~", false],
    ]
    for (const [name, data, kitty] of variants) {
      test(name, () => {
        setKittyProtocolActive(kitty)
        const comments = new TurnComments()
        const reader = open(["one"], comments)
        reader.comment(editor())
        type(reader, "ab")
        reader.composeInput(data)
        type(reader, "cd")
        expect(reader.composing()).toBe(true)
        reader.composeInput("\r")
        expect(comments.entries()).toEqual([["0:0", { quote: "one", text: "ab\ncd" }]])
      })
    }
  })

  test("a comment on a list item continuation quotes the dedented source", () => {
    const comments = new TurnComments()
    const reader = open(["1. Step\n\n   More about it.\n   Second line."], comments)
    reader.move(1)
    reader.render(60)
    reader.comment(editor())
    type(reader, "why?")
    reader.composeInput("\r")
    expect(comments.entries()).toEqual([["0:1", { quote: "More about it.\nSecond line.", text: "why?" }]])
  })

  test("c composes on the focused chunk and enter saves it inline under the chunk", () => {
    const comments = new TurnComments()
    const reader = open(["one\n\ntwo"], comments)
    reader.move(1)
    reader.render(60)
    expect(reader.comment(editor())).toBe(true)
    type(reader, "why two?")
    const composing = reader.render(60).map(strip)
    expect(reader.composing()).toBe(true)
    expect(composing.at(-1)).toContain("enter save · alt+enter newline · esc cancel")
    expect(composing.some((l) => l.includes("why two?"))).toBe(true)
    reader.composeInput("\r")
    expect(reader.composing()).toBe(false)
    expect(comments.entries()).toEqual([["0:1", { quote: "two", text: "why two?" }]])
    expect(reader.render(60).map(strip)).toEqual([
      "╭─ latest turn · 1 message · chunk 2/2 · 1 comment ────────╮",
      "│" + " ".repeat(58) + "│",
      "│  one" + " ".repeat(53) + "│",
      "│" + " ".repeat(58) + "│",
      "│  two" + " ".repeat(53) + "│",
      "│" + " ".repeat(58) + "│",
      "│  ┃ comment" + " ".repeat(47) + "│",
      "│  ┃ why two?" + " ".repeat(46) + "│",
      "│" + " ".repeat(58) + "│",
      "╰─── f unfocus · c comment · d delete · enter reply · esc ─╯",
    ])
  })

  test("the comment is dimmed with its chunk and shown below it in the frame", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "note on one")
    const reader = open(["one\n\ntwo"], comments)
    reader.move(1)
    const lines = reader.render(60)
    const row = lines.find((l) => strip(l).includes("note on one"))!
    expect(row).toContain("\x1b[2m")
    expect(lines.at(-1)).toContain("f unfocus · c comment · enter reply · ↑↓ chunk · esc")
    expect(lines.at(-1)).not.toContain("d delete")
  })

  test("c turns focus on first, and esc keeps the unsaved text for the next compose", () => {
    const comments = new TurnComments()
    const reader = open(["one\n\ntwo"], comments)
    reader.toggleFocus()
    expect(reader.focused()).toBe(false)
    reader.comment(editor())
    expect(reader.focused()).toBe(true)
    type(reader, "draft")
    reader.cancelComment()
    expect(reader.composing()).toBe(false)
    expect(comments.size).toBe(0)
    const again = editor()
    reader.comment(again)
    expect(again.getText()).toBe("draft")
  })

  test("editing starts from the saved comment; empty text deletes it; d deletes and c restores", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "saved")
    const reader = open(["one\n\ntwo"], comments)
    const e = editor()
    reader.comment(e)
    expect(e.getText()).toBe("saved")
    for (let i = 0; i < 5; i++) reader.composeInput("\x7f")
    reader.composeInput("\r")
    expect(comments.size).toBe(0)
    comments.save("0:0", "one", "back")
    reader.render(60)
    reader.deleteComment()
    expect(comments.size).toBe(0)
    expect(reader.render(60).some((l) => l.includes("back"))).toBe(false)
    const restore = editor()
    reader.comment(restore)
    expect(restore.getText()).toBe("back")
  })

  test("multi-line comments wrap and keep their line breaks", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "first line\n" + "word ".repeat(20).trim())
    const lines = open(["one"], comments).render(30).map(strip)
    const rows = lines.filter((l) => l.includes("┃")).map((l) => l.slice(3, -3).trimEnd())
    expect(rows[0]).toBe("┃ comment")
    expect(rows[1]).toBe("┃ first line")
    expect(rows.length).toBeGreaterThan(3)
    expect(lines.every((l) => l.length === 30)).toBe(true)
  })

  test("comments follow their message across the all/last toggle", () => {
    const comments = new TurnComments()
    const reader = open(["a1\n\na2", "b1"], comments)
    reader.comment(editor())
    type(reader, "on b1")
    reader.composeInput("\r")
    expect(comments.get("1:0")?.quote).toBe("b1")
    reader.toggle()
    reader.render(60)
    reader.toggleFocus()
    reader.toggleFocus()
    reader.render(60)
    reader.comment(editor())
    type(reader, "on a1")
    reader.composeInput("\r")
    expect(comments.entries().map(([k, c]) => [k, c.quote])).toEqual([["0:0", "a1"], ["1:0", "b1"]])
    const all = reader.render(60).map(strip)
    expect(all.findIndex((l) => l.includes("on a1"))).toBe(all.findIndex((l) => l.includes("a1")) + 3)
    expect(all.findIndex((l) => l.includes("on b1"))).toBe(all.findIndex((l) => l.includes("│  b1")) + 3)
    reader.toggle()
    const last = reader.render(80).map(strip)
    expect(last[0]).toContain("last of 2 messages · chunk 1/1 · 2 comments")
    expect(last.some((l) => l.includes("on a1"))).toBe(false)
    expect(last.some((l) => l.includes("on b1"))).toBe(true)
  })

  test("i composes a note on the whole turn, shown after the last chunk below a rule, never dimmed", () => {
    const comments = new TurnComments()
    const reader = open(["one\n\ntwo"], comments)
    expect(reader.note(editor())).toBe(true)
    expect(reader.composing()).toBe(true)
    type(reader, "overall")
    reader.composeInput("\r")
    expect(reader.composing()).toBe(false)
    expect(comments.note()).toEqual({ quote: "", text: "overall" })
    expect(comments.size).toBe(0)
    const lines = reader.render(60)
    expect(lines.map(strip).slice(0, -1)).toEqual([
      "╭─ latest turn · 1 message · chunk 1/2 · note ─────────────╮",
      "│" + " ".repeat(58) + "│",
      "│  one" + " ".repeat(53) + "│",
      "│" + " ".repeat(58) + "│",
      "│  two" + " ".repeat(53) + "│",
      "│" + " ".repeat(58) + "│",
      "│  ---" + " ".repeat(53) + "│",
      "│" + " ".repeat(58) + "│",
      "│  ┃ note" + " ".repeat(50) + "│",
      "│  ┃ overall" + " ".repeat(47) + "│",
      "│" + " ".repeat(58) + "│",
    ])
    expect(lines.find((l) => strip(l).includes("overall"))).not.toContain("\x1b[2m")
    expect(strip(lines.at(-1)!)).toContain("enter reply")
  })

  test("esc keeps an unsaved note for the next compose; empty text deletes the note", () => {
    const comments = new TurnComments()
    const reader = open(["one"], comments)
    reader.note(editor())
    type(reader, "half")
    reader.cancelComment()
    expect(comments.note()).toBeUndefined()
    const again = editor()
    reader.note(again)
    expect(again.getText()).toBe("half")
    reader.composeInput("\r")
    expect(comments.note()?.text).toBe("half")
    const edit = editor()
    reader.note(edit)
    expect(edit.getText()).toBe("half")
    for (let i = 0; i < 4; i++) reader.composeInput("\x7f")
    reader.composeInput("\r")
    expect(comments.note()).toBeUndefined()
  })

  test("the note does not turn focus on and stays with its turn across the all/last toggle", () => {
    const comments = new TurnComments()
    const reader = open(["a1", "b1"], comments)
    reader.toggleFocus()
    reader.note(editor())
    type(reader, "n")
    reader.composeInput("\r")
    expect(reader.focused()).toBe(false)
    reader.toggle()
    expect(reader.render(60).some((l) => strip(l).includes("┃ n"))).toBe(true)
  })

  test("the composed chunk stays in view above the editor", () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n\n")
    const reader = open([paragraphs], new TurnComments(), 20)
    for (let i = 0; i < 6; i++) reader.move(1)
    reader.render(60)
    reader.comment(editor())
    const lines = reader.render(60).map(strip)
    expect(lines).toHaveLength(15)
    const at = lines.findIndex((l) => l.includes("line 7"))
    const editorTop = lines.findIndex((l, i) => i > 0 && l.includes("────"))
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(editorTop)
  })

  const codes: Record<string, number> = { accent: 31, border: 34, muted: 90, borderMuted: 37, dim: 35 }
  const colored = { fg: (c: string, s: string) => `\x1b[${codes[c] ?? 36}m${s}\x1b[39m`, bold: (s: string) => s }
  const BORDER = "\x1b[34m"
  const MUTED = "\x1b[90m"
  const END = "\x1b[39m"
  const inner = (l: string) => l.slice(`\x1b[37m│${END}  `.length).replace(/ *\x1b\[37m│\x1b\[39m$/, "")

  test("the comment is set off by a blank line, a label and a border-colored gutter, its text muted", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "note")
    const reader = new TurnReader(colored, md, ["one\n\ntwo"], () => 40, false, false, comments)
    reader.toggleFocus()
    expect(reader.render(60).slice(2, 8).map(inner)).toEqual([
      "one",
      "",
      `${BORDER}┃ ${END}${BORDER}comment${END}`,
      `${BORDER}┃ ${END}${MUTED}note${END}`,
      "",
      "two",
    ])
  })

  test("focus dimming keeps the comment label and gutter visible and dims the text", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "note")
    const reader = new TurnReader(colored, md, ["one\n\ntwo"], () => 40, false, false, comments)
    reader.render(60)
    reader.move(1)
    const body = reader.render(60).slice(2, 8).map(inner)
    expect(body[0]).toStartWith("\x1b[2m")
    expect(body[2]).toBe(`${BORDER}┃ ${END}${BORDER}comment${END}`)
    expect(body[3]).toStartWith(`${BORDER}┃ ${END}\x1b[2m${MUTED}\x1b[2mnote`)
    expect(body[5]).toBe("two")
  })

  test("comment text stays plain: no markdown, no escape sequences or control characters", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "**bold** `code`\n# not a heading\n\x1b[31mred\x1b[0m\ttab\x07")
    const lines = open(["one"], comments).render(60).map(strip)
    const rows = lines.filter((l) => l.includes("┃")).map((l) => l.slice(3, -3).trimEnd())
    expect(rows).toEqual(["┃ comment", "┃ **bold** `code`", "┃ # not a heading", "┃ red  tab"])
  })

  test("narrow widths keep the gutter on every comment row and the frame intact", () => {
    const comments = new TurnComments()
    comments.save("0:0", "one", "a comment with several words and averyveryverylongunbrokenword")
    for (const width of [16, 10, 8]) {
      const lines = new TurnReader(plain, md, ["one"], () => 200, false, false, comments).render(width).map(strip)
      expect(lines.every((l) => l.length === width)).toBe(true)
      const rows = lines.slice(1, -1).map((l) => l.slice(3, -3))
      const at = rows.findIndex((l) => l.startsWith("┃"))
      const gutter = rows.slice(at).filter((l) => l.trim() !== "")
      expect(gutter.length).toBeGreaterThan(2)
      expect(gutter.every((l) => l.startsWith(width > 10 ? "┃ " : "┃"))).toBe(true)
      expect(rows.slice(at + 1).join("").replace(/[┃ ]/g, "")).toBe(
        "acommentwithseveralwordsandaveryveryverylongunbrokenword",
      )
    }
  })

  test("a comment taller than the viewport scrolls with its chunk, label first", () => {
    const comments = new TurnComments()
    comments.save("0:1", "two", Array.from({ length: 30 }, (_, i) => `note ${i + 1}`).join("\n"))
    const reader = open(["one\n\ntwo\n\nthree"], comments, 20)
    reader.move(1)
    const lines = reader.render(60).map(strip)
    expect(lines).toHaveLength(15)
    expect(lines[2]).toContain("two")
    expect(lines[4]).toContain("┃ comment")
    reader.move(1)
    const next = reader.render(60).map(strip)
    expect(next.some((l) => l.includes("three"))).toBe(true)
    expect(next.some((l) => l.includes("note 30"))).toBe(true)
  })

  test("the footer drops low priority hints to fit", () => {
    const comments = new TurnComments()
    comments.save("1:0", "b", "x")
    const paragraphs = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n\n")
    const reader = new TurnReader(plain, md, ["a", paragraphs], () => 16, false, true, comments)
    const wide = reader.render(86).at(-1)!
    expect(wide).toContain("enter reply")
    expect(wide).toContain("c comment")
    const narrow = reader.render(54).at(-1)!
    expect(narrow).toHaveLength(54)
    expect(narrow).toContain(" f unfocus · c comment · d delete · enter reply ")
    expect(narrow).not.toContain("s speak")
  })
})

describe("TurnReader speech", () => {
  test("outside focus mode speaks the displayed messages", () => {
    const reader = new TurnReader(plain, md, ["first", "one\n\ntwo"], () => 40, false, true)
    reader.render(60)
    reader.toggleFocus()
    expect(reader.spoken()).toEqual(["one\n\ntwo"])
    reader.toggle()
    expect(reader.spoken()).toEqual(["first", "one\n\ntwo"])
  })

  test("in focus mode speaks only the focused chunk, following navigation", () => {
    const reader = new TurnReader(plain, md, ["# Title\nintro\n\nsecond\n\nthird"], () => 40, false, true)
    reader.render(60)
    expect(reader.spoken()).toEqual(["# Title\nintro"])
    reader.move(1)
    expect(reader.spoken()).toEqual(["second"])
    reader.move(1)
    expect(reader.spoken()).toEqual(["third"])
    reader.toggleFocus()
    expect(reader.spoken()).toEqual(["# Title\nintro\n\nsecond\n\nthird"])
  })

  test("a focused chunk is spoken without its comment, a list continuation dedented", () => {
    const comments = new TurnComments()
    comments.save("0:1", "  more", "my note")
    const reader = new TurnReader(plain, md, ["- item\n\n  more"], () => 40, false, true, comments)
    reader.render(60)
    reader.move(1)
    expect(reader.render(60).some((l) => l.includes("my note"))).toBe(true)
    expect(reader.spoken()).toEqual(["more"])
  })

  test("after toggling messages in focus mode speaks a chunk of the new view before a render", () => {
    const reader = new TurnReader(plain, md, ["first\n\nalpha", "second"], () => 40, false, true)
    reader.render(60)
    reader.toggle()
    expect(reader.spoken()).toEqual(["first"])
  })

  test("hints that s speaks the chunk while focused", () => {
    const reader = new TurnReader(plain, md, ["one\n\ntwo"], () => 40, false, true)
    expect(reader.render(80).at(-1)).toContain("s speak chunk · f unfocus")
    reader.toggleFocus()
    expect(reader.render(80).at(-1)).toContain("s speak · f focus")
    expect(reader.render(80).at(-1)).not.toContain("s speak chunk")
  })
})

describe("TurnReader copy", () => {
  test("only focus mode has a source to copy: the focused chunk, following navigation", () => {
    const reader = new TurnReader(plain, md, ["# Title\nintro\n\nsecond"], () => 40)
    expect(reader.focusedSource()).toBeUndefined()
    reader.render(60)
    expect(reader.focusedSource()).toBe("# Title\nintro")
    reader.move(1)
    expect(reader.focusedSource()).toBe("second")
    reader.toggleFocus()
    expect(reader.focusedSource()).toBeUndefined()
  })

  test("the copied source keeps its markdown and leaves out the chunk's comment", () => {
    const comments = new TurnComments()
    comments.save("0:0", "**bold** `code`", "my note")
    const reader = new TurnReader(plain, md, ["**bold** `code`"], () => 40, false, false, comments)
    expect(reader.render(60).some((l) => l.includes("my note"))).toBe(true)
    expect(reader.focusedSource()).toBe("**bold** `code`")
  })

  test("a flash replaces the hints until cleared, fits narrow widths and yields to the composer", () => {
    const reader = new TurnReader(plain, md, ["one\n\ntwo"], () => 40)
    reader.render(80)
    reader.showFlash("copied")
    expect(reader.render(80).at(-1)).toContain(" copied ")
    expect(reader.render(80).at(-1)).not.toContain("f unfocus")
    reader.showFlash("copy failed: " + "x".repeat(100))
    const narrow = reader.render(30).at(-1)!
    expect(visibleWidth(narrow)).toBe(30)
    expect(narrow).toContain("copy failed")
    reader.comment(new Editor({ terminal: { rows: 40 }, requestRender: () => {} } as never, { borderColor: id, selectList: {} as never }))
    expect(reader.render(80).at(-1)).toContain("enter save")
    reader.cancelComment()
    expect(reader.render(80).at(-1)).toContain("copy failed")
    reader.clearFlash()
    expect(reader.render(80).at(-1)).toContain(`f unfocus · ${COPY_KEY} copy`)
  })

  test("hints the copy key only while focused, dropping it first when narrow", () => {
    const reader = new TurnReader(plain, md, ["one\n\ntwo"], () => 40)
    expect(reader.render(80).at(-1)).toContain(`f unfocus · ${COPY_KEY} copy · c comment`)
    expect(reader.render(40).at(-1)).not.toContain(`${COPY_KEY} copy`)
    reader.toggleFocus()
    expect(reader.render(80).at(-1)).not.toContain(`${COPY_KEY} copy`)
  })
})

describe("TurnReader heading navigation", () => {
  const SGR = /\x1b\[[0-9;]*m/g
  const strip = (l: string) => l.replace(SGR, "")
  const head = (lines: string[]) => /chunk \d+\/\d+/.exec(lines[0]!)?.[0]
  const foot = (lines: string[]) => strip(lines.at(-1)!)
  const first = (lines: string[]) => strip(lines[2]!).replace(/^│\s*|\s*│$/g, "")
  const section = (title: string, n: number) =>
    [`## ${title}`, ...Array.from({ length: n }, (_, i) => `${title} ${i + 1}`)].join("\n\n")
  const doc = ["intro", section("A", 6), "```md\n# not a heading\n```", section("B", 6), section("C", 1)].join("\n\n")
  const open = (messages: string[], rows = 16) => {
    const reader = new TurnReader(plain, md, messages, () => rows)
    reader.render(60)
    return reader
  }

  test("steps through headings both ways, scrolling each to the top, without wrapping", () => {
    const reader = open([doc])
    const steps: [1 | -1, string, string, string][] = [
      [1, "chunk 2/18", "A", "heading 1/3"],
      [1, "chunk 10/18", "B", "heading 2/3"],
      [1, "chunk 17/18", "C", "heading 3/3"],
      [1, "chunk 17/18", "C", "no next heading"],
      [-1, "chunk 10/18", "B", "heading 2/3"],
      [-1, "chunk 2/18", "A", "heading 1/3"],
      [-1, "chunk 2/18", "A", "no previous heading"],
    ]
    for (const [direction, chunk, title, flash] of steps) {
      const moved = reader.jumpHeading(direction)
      const lines = reader.render(60)
      expect(moved).toBe(!flash.startsWith("no "))
      expect(head(lines)).toBe(chunk)
      expect(first(lines)).toContain(title)
      expect(foot(lines)).toContain(` ${flash} `)
    }
  })

  test("a heading in a fence is not a jump target", () => {
    const reader = open([doc])
    reader.jumpHeading(1)
    reader.jumpHeading(1)
    expect(first(reader.render(60))).not.toContain("not a heading")
  })

  test("the last heading near the end is still scrolled to the top", () => {
    const reader = open([doc])
    reader.bottom()
    reader.jumpHeading(-1)
    expect(first(reader.render(60))).toContain("C")
  })

  test("with focus off it turns focus on, counting the first chunk in view", () => {
    const reader = open([doc])
    reader.toggleFocus()
    reader.jumpHeading(1)
    expect(reader.focused()).toBe(true)
    expect(head(reader.render(60))).toBe("chunk 2/18")
  })

  test("jumps across messages in the all-messages view", () => {
    const reader = open(["# one\n\na", "b\n\n# two"], 40)
    expect(reader.jumpHeading(1)).toBe(true)
    expect(foot(reader.render(60))).toContain(" heading 1/1 ")
    reader.toggle()
    reader.render(60)
    reader.jumpHeading(1)
    expect(head(reader.render(60))).toBe("chunk 4/4")
    reader.jumpHeading(-1)
    const lines = reader.render(60)
    expect(head(lines)).toBe("chunk 1/4")
    expect(foot(lines)).toContain(" heading 1/2 ")
  })

  test("without headings reports so and hides the hint", () => {
    const reader = open(["one\n\ntwo"], 40)
    expect(foot(reader.render(86))).not.toContain("heading")
    expect(reader.jumpHeading(1)).toBe(false)
    expect(foot(reader.render(86))).toContain(" no headings ")
    const headed = open(["# one\n\ntwo"], 40)
    expect(foot(headed.render(120))).toContain("ctrl+↑↓ heading")
  })
})

describe("TurnReader questions view", () => {
  const SGR = /\x1b\[[0-9;]*m/g
  const strip = (l: string) => l.replace(SGR, "")
  const inner = (lines: string[]) =>
    lines.slice(2, -2).map((l) => strip(l).replace(/^│\s*|\s*│$/g, "")).filter((l) => l !== "")
  const foot = (lines: string[]) => strip(lines.at(-1)!)
  const last = "plan\n\nmore\n\n## Questions\n\n1. first?\n2. second?"
  const open = (messages: string[], comments = new TurnComments(), rows = 40) => {
    const reader = new TurnReader(plain, md, messages, () => rows, false, false, comments)
    reader.render(60)
    return reader
  }

  test("the header counts the questions of the last message and the footer hints n", () => {
    const reader = open(["## Questions\n\n1. old?", last])
    const lines = reader.render(100)
    expect(lines[0]).toContain(" · 2 questions ")
    expect(foot(lines)).toContain("n questions")
    const none = open(["## Questions\n\n1. old?", "no section"])
    expect(none.render(100)[0]).not.toContain("question")
    expect(foot(none.render(100))).not.toContain("n questions")
  })

  test("n shows only the questions section of the last message without its heading, n again restores the view", () => {
    const reader = open(["earlier", last], new TurnComments(), 40)
    reader.toggle()
    reader.render(60)
    reader.move(1)
    reader.move(1)
    expect(reader.toggleQuestions()).toBe(true)
    const q = reader.render(60)
    expect(inner(q)).toEqual(["1. first?", "2. second?"])
    expect(reader.render(100)[0]).toContain("latest turn · QUESTIONS · chunk 1/2 · 2 questions")
    expect(foot(q)).toContain("n full")
    expect(foot(q)).not.toContain("a last")
    reader.toggle()
    expect(reader.render(100)[0]).toContain("chunk 1/2")
    expect(reader.toggleQuestions()).toBe(true)
    expect(reader.render(100)[0]).toContain("all 2 messages · chunk 3/6")
  })

  test("comments in the questions view are the comments of the full view", () => {
    const comments = new TurnComments()
    const reader = open([last], comments)
    reader.toggleQuestions()
    reader.render(60)
    reader.comment(new Editor({ terminal: { rows: 40 }, requestRender: () => {} } as never, { borderColor: id, selectList: {} as never }))
    reader.composeInput("x")
    reader.composeInput("\r")
    reader.toggleQuestions()
    reader.render(60)
    expect(comments.get("0:3")?.text).toBe("x")
    expect(comments.get("0:3")?.quote).toBe("1. first?")
  })

  test("comment jumps in the questions view point at comments outside it", () => {
    const comments = new TurnComments()
    comments.save("0:0", "plan", "early")
    const reader = open([last], comments)
    reader.toggleQuestions()
    reader.render(60)
    expect(reader.jumpComment(1)).toBe(false)
    expect(foot(reader.render(100))).toContain(" no comments here · 1 outside the questions (n full) ")
  })

  test("without a questions section n flashes and changes nothing", () => {
    const reader = open(["plan\n\n**Questions**\n\n1. a?"])
    expect(reader.toggleQuestions()).toBe(false)
    expect(reader.questionsShown()).toBe(false)
    expect(foot(reader.render(60))).toContain(" no questions ")
  })

  test("with focus off speaks the questions section only", () => {
    const reader = open([last])
    reader.toggleFocus()
    reader.toggleQuestions()
    expect(reader.spoken()).toEqual(["1. first?\n\n2. second?"])
  })

  test("a heading chunk with text of its own stays in the questions view", () => {
    const reader = open(["plan\n\n## Questions\nOnly this?"])
    reader.toggleQuestions()
    expect(inner(reader.render(60))).toEqual(["Questions", "Only this?"])
  })

  test("switching turns leaves the questions view", () => {
    const reader = open([last])
    reader.toggleQuestions()
    reader.showTurn(["other"], new TurnComments(), { index: 0, total: 2, latest: false })
    expect(reader.questionsShown()).toBe(false)
    expect(inner(reader.render(60))).toEqual(["other"])
  })
})

describe("TurnReader question links", () => {
  const SGR = /\x1b\[[0-9;]*m/g
  const strip = (l: string) => l.replace(SGR, "")
  const head = (lines: string[]) => strip(lines[0]!)
  const foot = (lines: string[]) => strip(lines.at(-1)!)
  const first = (lines: string[]) => strip(lines[2]!).replace(/^│\s*|\s*│$/g, "")
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `para ${i + 1}`).join("\n\n")
  const last = [
    "## Cache scope", filler(6), "## Naming", filler(6),
    "## Questions",
    "1. Per session or per context? See [Cache scope](#cache-scope).",
    "2. Which name? See [Naming](#naming) and [cache](#cache-scope).",
    "3. Ship it?",
  ].join("\n\n")
  const open = (messages: string[], rows = 16) => {
    const reader = new TurnReader(plain, md, messages, () => rows)
    reader.render(60)
    return reader
  }

  test("l follows the focused question's link to its heading at the top, n returns to the question", () => {
    const reader = open([last])
    reader.toggleQuestions()
    reader.render(60)
    expect(foot(reader.render(120))).toContain("l link")
    expect(reader.follow()).toBe(true)
    let lines = reader.render(120)
    expect(reader.questionsShown()).toBe(false)
    expect(first(lines)).toBe("Cache scope")
    expect(head(lines)).toContain("chunk 1/")
    expect(foot(lines)).toContain(" n back to the question ")
    reader.clearFlash()
    expect(foot(reader.render(120))).toContain("n back")
    reader.toggleQuestions()
    lines = reader.render(120)
    expect(reader.questionsShown()).toBe(true)
    expect(head(lines)).toContain("chunk 1/3")
    reader.toggleQuestions()
    expect(foot(reader.render(120))).toContain("n questions")
  })

  test("l again cycles through the question's links", () => {
    const reader = open([last])
    reader.toggleQuestions()
    reader.render(60)
    reader.move(1)
    reader.render(60)
    reader.follow()
    expect(first(reader.render(120))).toBe("Naming")
    expect(foot(reader.render(120))).toContain("link 1/2 (l next)")
    expect(reader.follow()).toBe(true)
    expect(first(reader.render(120))).toBe("Cache scope")
    reader.follow()
    expect(first(reader.render(120))).toBe("Naming")
    reader.toggleQuestions()
    expect(head(reader.render(120))).toContain("chunk 2/3")
  })

  test("a question without links or with a dangling one flashes and stays", () => {
    const reader = open([last + "\n\n4. Or [this](#nowhere)?"])
    reader.toggleQuestions()
    reader.render(60)
    reader.move(1)
    reader.move(1)
    reader.render(60)
    expect(reader.follow()).toBe(false)
    expect(foot(reader.render(120))).toContain(" no link in this question ")
    reader.move(1)
    reader.render(60)
    expect(reader.follow()).toBe(false)
    expect(reader.questionsShown()).toBe(true)
    expect(foot(reader.render(120))).toContain(" no section #nowhere ")
  })

  test("with focus off it follows the first linked question in view", () => {
    const reader = open([last])
    reader.toggleFocus()
    reader.toggleQuestions()
    reader.render(60)
    expect(reader.follow()).toBe(true)
    expect(reader.focused()).toBe(true)
    expect(first(reader.render(120))).toBe("Cache scope")
  })

  test("a heading only in an earlier message switches to all messages", () => {
    const reader = open(["## Background\n\nwhy", "plan\n\n## Questions\n\n1. See [why](#background)?"], 40)
    reader.toggleQuestions()
    reader.render(60)
    expect(reader.follow()).toBe(true)
    const lines = reader.render(120)
    expect(head(lines)).toContain("all 2 messages")
    expect(first(lines)).toBe("Background")
  })

  test("in-page links render as their text only, other links keep their URL", () => {
    const theme = anchorlessTheme({ ...md, linkUrl: (s) => `<${s}>` })
    expect(theme.linkUrl(" (#cache-scope)")).toBe("")
    expect(theme.linkUrl(" (https://x.y/#a)")).toBe("< (https://x.y/#a)>")
    const reader = open([last], 40)
    reader.toggleQuestions()
    const body = reader.render(100).map(strip).join("\n")
    expect(body).toContain("See Cache scope.")
    expect(body).not.toContain("(#")
  })

  test("outside the questions view without a followed link it flashes", () => {
    const reader = open([last])
    expect(reader.follow()).toBe(false)
    expect(foot(reader.render(120))).toContain(" no link to follow (n questions) ")
  })
})

describe("TurnReader comment navigation", () => {
  const SGR = /\x1b\[[0-9;]*m/g
  const strip = (l: string) => l.replace(SGR, "")
  const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n\n")
  const head = (lines: string[]) => /chunk \d+\/\d+/.exec(lines[0]!)?.[0]
  const foot = (lines: string[]) => strip(lines.at(-1)!)
  const shows = (lines: string[], s: string) => lines.slice(1, -1).some((l) => strip(l).includes(s))
  const withComments = (...entries: [string, string][]) => {
    const comments = new TurnComments()
    for (const [key, text] of entries) comments.save(key, "q", text)
    return comments
  }
  const open = (messages: string[], comments: TurnComments, rows = 16) => {
    const reader = new TurnReader(plain, md, messages, () => rows, false, false, comments)
    reader.render(60)
    return reader
  }

  test("without comments reports so and leaves focus and scroll alone", () => {
    const reader = open([paragraphs(30)], new TurnComments())
    reader.toggleFocus()
    reader.scroll(4)
    const before = reader.render(60)
    expect(reader.jumpComment(1)).toBe(false)
    const after = reader.render(60)
    expect(foot(after)).toContain(" no comments (c comment) ")
    expect(reader.focused()).toBe(false)
    expect(after.slice(0, -1)).toEqual(before.slice(0, -1))
    reader.clearFlash()
    expect(foot(reader.render(60))).not.toContain("comment ")
  })

  test("steps through commented chunks only, both ways, wrapping at either end", () => {
    const reader = open([paragraphs(30)], withComments(["0:4", "on five"], ["0:20", "on twenty-one"]))
    const steps: [1 | -1, string, string][] = [
      [1, "chunk 5/30", "comment 1/2"],
      [1, "chunk 21/30", "comment 2/2"],
      [1, "chunk 5/30", "comment 1/2 · wrapped"],
      [-1, "chunk 21/30", "comment 2/2 · wrapped"],
      [-1, "chunk 5/30", "comment 1/2"],
    ]
    for (const [direction, chunk, flash] of steps) {
      expect(reader.jumpComment(direction)).toBe(true)
      const lines = reader.render(60)
      expect(head(lines)).toBe(chunk)
      expect(foot(lines)).toContain(` ${flash} `)
      expect(shows(lines, chunk === "chunk 5/30" ? "┃ on five" : "┃ on twenty-one")).toBe(true)
    }
  })

  test("from an uncommented chunk the jump lands on the nearest commented chunk in that direction", () => {
    const reader = open([paragraphs(30)], withComments(["0:4", "a"], ["0:20", "b"]))
    for (let i = 0; i < 10; i++) reader.move(1)
    reader.jumpComment(-1)
    expect(head(reader.render(60))).toBe("chunk 5/30")
    for (let i = 0; i < 6; i++) reader.move(1)
    reader.jumpComment(1)
    expect(head(reader.render(60))).toBe("chunk 21/30")
  })

  test("a single comment reports that it is the only one", () => {
    const reader = open(["one\n\ntwo"], withComments(["0:1", "x"]), 40)
    reader.jumpComment(1)
    expect(foot(reader.render(60))).toContain(" comment 1/1 ")
    reader.jumpComment(1)
    const lines = reader.render(60)
    expect(head(lines)).toBe("chunk 2/2")
    expect(foot(lines)).toContain(" comment 1/1 · only comment ")
  })

  test("with focus off it turns focus on, counting the first chunk in view", () => {
    const reader = open([paragraphs(30)], withComments(["0:4", "a"], ["0:20", "b"]))
    reader.toggleFocus()
    reader.scroll(8)
    expect(head(reader.render(60))).toBeUndefined()
    reader.jumpComment(-1)
    expect(reader.focused()).toBe(true)
    expect(head(reader.render(60))).toBe("chunk 5/30")

    const inView = open([paragraphs(30)], withComments(["0:4", "a"], ["0:20", "b"]))
    inView.toggleFocus()
    inView.scroll(8)
    inView.jumpComment(1)
    const lines = inView.render(60)
    expect(head(lines)).toBe("chunk 5/30")
    expect(foot(lines)).toContain(" comment 1/2 ")
  })

  test("in the last-message view comments on earlier messages are hidden and pointed out", () => {
    const comments = withComments(["0:0", "early"])
    const reader = open(["a1\n\na2", "b1\n\nb2"], comments, 40)
    reader.toggleFocus()
    expect(reader.jumpComment(1)).toBe(false)
    const none = reader.render(86)
    expect(foot(none)).toContain(" no comments here · 1 in earlier messages (A all) ")
    expect(reader.focused()).toBe(false)

    comments.save("1:1", "b2", "late")
    reader.jumpComment(1)
    const one = reader.render(80)
    expect(head(one)).toBe("chunk 2/2")
    expect(foot(one)).toContain(" comment 1/1 · 1 hidden (A all) ")

    reader.toggle()
    reader.render(80)
    reader.jumpComment(1)
    const all = reader.render(80)
    expect(head(all)).toBe("chunk 4/4")
    expect(foot(all)).toContain(" comment 2/2 ")
    expect(foot(all)).not.toContain("hidden")
    reader.jumpComment(1)
    const back = reader.render(80)
    expect(head(back)).toBe("chunk 1/4")
    expect(foot(back)).toContain(" comment 1/2 · wrapped ")
    expect(shows(back, "┃ early")).toBe(true)
  })

  test("a chunk taller than the view scrolls to show its comment below the end of the chunk", () => {
    const tall = Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n")
    const reader = open(["intro\n\n```\n" + tall + "\n```\n\nend"], withComments(["0:1", "short note"]))
    reader.jumpComment(1)
    const lines = reader.render(60)
    expect(head(lines)).toBe("chunk 2/3")
    expect(shows(lines, "┃ comment")).toBe(true)
    expect(shows(lines, "┃ short note")).toBe(true)
    expect(strip(lines[2]!)).toContain("row ")
    expect(shows(lines, "intro")).toBe(false)
  })

  test("a comment taller than the view is shown from its label", () => {
    const note = Array.from({ length: 20 }, (_, i) => `note ${i + 1}`).join("\n")
    const reader = open(["intro\n\nbody\n\nend"], withComments(["0:1", note]))
    reader.jumpComment(1)
    const lines = reader.render(60)
    expect(head(lines)).toBe("chunk 2/3")
    expect(strip(lines[2]!)).toContain("┃ comment")
    expect(shows(lines, "┃ note 1")).toBe(true)
  })

  test("hints the comment keys when a commented chunk is in view and there is room", () => {
    const reader = open(["one\n\ntwo"], new TurnComments(), 40)
    expect(foot(reader.render(86))).not.toContain("{} comment")
    const hidden = open(["a", "one"], withComments(["0:0", "x"]), 40)
    expect(foot(hidden.render(86))).not.toContain("{} comment")
    const shown = open(["one\n\ntwo"], withComments(["0:1", "x"]), 40)
    expect(foot(shown.render(86))).toContain("↑↓ chunk · {} comment · esc")
    expect(foot(shown.render(60))).not.toContain("{} comment")
    shown.toggleFocus()
    expect(foot(shown.render(86))).toContain("{} comment")
  })

  test("does nothing while composing", () => {
    const comments = withComments(["0:1", "x"])
    const reader = open(["one\n\ntwo"], comments, 40)
    reader.comment(new Editor({ terminal: { rows: 40 }, requestRender: () => {} } as never, { borderColor: id, selectList: {} as never }))
    expect(reader.jumpComment(1)).toBe(false)
    expect(head(reader.render(60))).toBe("chunk 1/2")
  })
})

describe("TurnReader turn navigation", () => {
  const head = (lines: string[]) => lines[0]!
  const editor = () =>
    new Editor({ terminal: { rows: 40 }, requestRender: () => {} } as never, { borderColor: id, selectList: {} as never })

  test("the header shows the turn position, latest or earlier, and a single turn reads as before", () => {
    const latest = new TurnReader(plain, md, ["x"], () => 40, false, false, new TurnComments(), { index: 2, total: 3, latest: true })
    expect(head(latest.render(60))).toStartWith("╭─ latest turn 3/3 · 1 message ")
    expect(latest.render(86).at(-1)).toContain("←→ turn")
    const only = new TurnReader(plain, md, ["x"], () => 40, false, false, new TurnComments(), { index: 0, total: 1, latest: true })
    expect(head(only.render(60))).toStartWith("╭─ latest turn · 1 message ")
    expect(only.render(86).at(-1)).not.toContain("←→")
  })

  test("showTurn swaps messages and comments, keeps the mode and focus, and starts at the top", () => {
    const newer = new TurnComments()
    newer.save("1:0", "b1", "on newer")
    const older = new TurnComments()
    const reader = new TurnReader(plain, md, ["a1", "b1\n\nb2"], () => 40, true, false, newer, { index: 1, total: 2, latest: true })
    reader.toggle()
    reader.render(60)
    reader.move(1)
    reader.move(1)
    expect(head(reader.render(60))).toContain("chunk 3/3")
    reader.showFlash("x")
    expect(reader.showTurn(["c1\n\nc2", "d1"], older, { index: 0, total: 2, latest: false })).toBe(true)
    const lines = reader.render(60)
    expect(head(lines)).toStartWith("╭─ turn 1/2 · all 2 messages · chunk 1/3 ")
    expect(head(lines)).not.toContain("snapshot")
    expect(head(lines)).not.toContain("comment")
    expect(lines.some((l) => l.includes("on newer"))).toBe(false)
    expect(lines.at(-1)).not.toContain(" x ")
    expect(reader.latest()).toBe(false)
    reader.render(60)
    reader.comment(editor())
    reader.composeInput("o")
    reader.composeInput("\r")
    expect(older.entries()).toEqual([["0:0", { quote: "c1", text: "o" }]])
    expect(newer.entries()).toEqual([["1:0", { quote: "b1", text: "on newer" }]])
  })

  test("showTurn is ignored while composing", () => {
    const reader = new TurnReader(plain, md, ["a"], () => 40, false, false, new TurnComments(), { index: 1, total: 2, latest: true })
    reader.render(60)
    reader.comment(editor())
    expect(reader.showTurn(["b"], new TurnComments(), { index: 0, total: 2, latest: false })).toBe(false)
    expect(head(reader.render(60))).toContain("latest turn 2/2")
  })
})
