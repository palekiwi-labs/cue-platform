import { describe, expect, test } from "bun:test"
import { branchMessages, MAX_LINES, MessageList, previewLines } from "./list"

const theme = { fg: (_: unknown, s: string) => s, bold: (s: string) => s }
const turn = (key: string, prompt: string, texts: string[], latest = false) => ({ key, prompt, texts, latest })

describe("branchMessages", () => {
  test("lists each turn's prompt then its agent texts, numbered by turn, skipping empty prompts", () => {
    const messages = branchMessages([turn("a", "q1", ["r1", "r2"]), turn("b", "", ["r3"]), turn("c", "q3", [], true)])
    expect(messages).toEqual([
      { role: "user", turn: 1, key: "a", text: "q1" },
      { role: "agent", turn: 1, key: "a", text: "r1", last: false },
      { role: "agent", turn: 1, key: "a", text: "r2", last: true },
      { role: "agent", turn: 2, key: "b", text: "r3", last: true },
      { role: "user", turn: 3, key: "c", text: "q3" },
    ])
  })
})

describe("previewLines", () => {
  test("keeps short text whole and collapses blank runs", () => {
    expect(previewLines("one\n\n\n\ntwo", 40)).toEqual({ lines: ["one", "", "two"], cut: 0 })
  })

  test("cuts after the line limit and counts the rest", () => {
    const text = Array.from({ length: MAX_LINES + 3 }, (_, i) => `line ${i}`).join("\n")
    const { lines, cut } = previewLines(text, 40)
    expect(lines).toHaveLength(MAX_LINES)
    expect(cut).toBe(3)
  })
})

describe("MessageList", () => {
  const messages = branchMessages([turn("a", "first question", ["first answer"]), turn("b", "second question", ["second answer"], true)])

  test("opens on the latest message, highlighted, with a role marker and turn number", () => {
    const lines = new MessageList(theme, () => 40, messages).render(60)
    expect(lines[0]).toContain("messages · 4/4")
    const selected = lines.find((l) => l.includes("agent · turn 2"))!
    expect(selected).not.toContain("\x1b[2m")
    expect(selected).not.toContain("›")
    expect(lines.find((l) => l.includes("you · turn 1"))).toContain("\x1b[2m")
  })

  const multi = branchMessages([turn("a", "q1", ["r1a", "r1b"]), turn("b", "q2", ["r2a", "r2b"], true)])
  const texts = (list: MessageList) => {
    const lines = list.render(60).join("\n")
    return ["q1", "r1a", "r1b", "q2", "r2a", "r2b"].filter((t) => lines.includes(t))
  }

  test("separates turns with a rule and messages within a turn with a blank line", () => {
    const lines = new MessageList(theme, () => 40, multi).render(60).map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").slice(1, -1).trim())
    const at = (text: string) => lines.findIndex((l) => l === text)
    expect(lines[at("q1") + 1]).toBe("")
    expect(lines[at("r1b") + 1]).toMatch(/^─+$/)
    expect(lines[at("q2") + 1]).toBe("")
    expect(lines.filter((l) => /^─+$/.test(l))).toHaveLength(1)
  })

  test("shows only each turn's last agent message until all are toggled on", () => {
    const list = new MessageList(theme, () => 40, multi)
    expect(texts(list)).toEqual(["q1", "r1b", "q2", "r2b"])
    list.toggleAll()
    expect(texts(list)).toEqual(["q1", "r1a", "r1b", "q2", "r2a", "r2b"])
    expect(list.render(60)[0]).toContain("all messages · 6/6")
    list.toggleAll()
    expect(texts(list)).toEqual(["q1", "r1b", "q2", "r2b"])
  })

  test("toggles listing only the user messages, keeping the cursor near its message", () => {
    const list = new MessageList(theme, () => 40, multi)
    list.move(-2)
    expect(list.current()!.text).toBe("r1b")
    list.toggleUser()
    expect(texts(list)).toEqual(["q1", "q2"])
    expect(list.current()!.text).toBe("q1")
    list.toggleUser()
    expect(list.current()!.text).toBe("q1")
    list.toggleUser()
    list.toggleAll()
    expect(texts(list)).toEqual(["q1", "r1a", "r1b", "q2", "r2a", "r2b"])
  })

  test("moves the cursor within bounds", () => {
    const list = new MessageList(theme, () => 40, messages)
    list.move(1)
    expect(list.current()!.text).toBe("second answer")
    list.top()
    list.move(-1)
    expect(list.current()!.text).toBe("first question")
    list.bottom()
    expect(list.current()!.text).toBe("second answer")
  })

  test("marks cut messages", () => {
    const long = Array.from({ length: MAX_LINES + 2 }, (_, i) => `l${i}`).join("\n")
    const lines = new MessageList(theme, () => 40, branchMessages([turn("a", long, [])])).render(60)
    expect(lines.some((l) => l.includes("… 2 more lines"))).toBe(true)
  })

  test("t scrolls the selected message to the top of the view and keeps it there", () => {
    const many = branchMessages(Array.from({ length: 10 }, (_, i) => turn(`k${i}`, `question ${i}`, [`answer ${i}`])))
    const list = new MessageList(theme, () => 30, many)
    list.top()
    list.move(4)
    expect(list.current()!.text).toBe("question 2")
    list.render(60)
    list.toTop()
    expect(list.render(60)[1]).toContain("you · turn 3")
    expect(list.render(60)[1]).toContain("you · turn 3")
    list.move(1)
    expect(list.render(60)[1]).toContain("you · turn 3")
  })

  test("t lifts a message near the end to the top, padding below, until it scrolls back", () => {
    const many = branchMessages(Array.from({ length: 10 }, (_, i) => turn(`k${i}`, `question ${i}`, [`answer ${i}`])))
    const list = new MessageList(theme, () => 30, many)
    const height = list.render(60).length
    list.toTop()
    const lines = list.render(60)
    expect(lines).toHaveLength(height)
    expect(lines[1]).toContain("agent · turn 10")
    expect(lines.at(-2)!.slice(1, -1).trim()).toBe("")
    list.move(-1)
    expect(list.render(60)[1]).toContain("you · turn 10")
    list.move(-1)
    list.move(-1)
    list.move(-1)
    expect(list.render(60)[1]).not.toContain("turn 10")
  })

  test("scrolls to keep the selected message visible", () => {
    const many = branchMessages(Array.from({ length: 10 }, (_, i) => turn(`k${i}`, `question ${i}`, [`answer ${i}`])))
    const list = new MessageList(theme, () => 20, many)
    expect(list.render(60).some((l) => l.includes("answer 9"))).toBe(true)
    list.top()
    const lines = list.render(60)
    expect(lines.some((l) => l.includes("question 0"))).toBe(true)
    expect(lines.some((l) => l.includes("answer 9"))).toBe(false)
  })
})
