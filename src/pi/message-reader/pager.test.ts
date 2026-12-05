import { describe, expect, test } from "bun:test"
import { fitLines, TurnPager, userRows } from "./pager"
import { readerHeight } from "../turn-reader/reader"

const theme = { fg: (_: unknown, s: string) => s, bold: (s: string) => s }
const turn = (key: string, prompt: string, texts: string[], latest = false) => ({ key, prompt, texts, latest })
const inside = (lines: string[]) => lines.slice(1, -1).map((l) => l.slice(1, -1).trim())

describe("fitLines", () => {
  test("keeps text that fits and collapses blank runs", () => {
    expect(fitLines("one\n\n\n\ntwo", 40, 5)).toEqual({ lines: ["one", "", "two"], cut: 0 })
  })

  test("leaves the last row for the cut marker", () => {
    const text = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n")
    expect(fitLines(text, 40, 4)).toEqual({ lines: ["line 0", "line 1", "line 2"], cut: 7 })
  })
})

describe("TurnPager", () => {
  const turns = [
    turn("a", "first question", ["first note", "first answer"]),
    turn("b", "second question", ["second answer"], true),
  ]

  test("opens on the latest turn at a fixed height, user on top, agent below", () => {
    const lines = new TurnPager(theme, () => 40, turns).render(60)
    expect(lines).toHaveLength(readerHeight(40))
    expect(lines[0]).toContain("messages · latest turn 2/2")
    const body = inside(lines)
    expect(body[0]).toBe("second question")
    expect(body).not.toContain("you")
    const agent = body.indexOf("agent")
    expect(agent).toBe(userRows(body.length) + 1)
    expect(body[agent - 1]).toMatch(/^─+$/)
    expect(body[agent + 1]).toBe("second answer")
  })

  test("keeps the same height and section positions on every turn", () => {
    const pager = new TurnPager(theme, () => 40, [turn("a", "short", ["x"]), turn("b", "long\n".repeat(50), ["y\n".repeat(80)], true)])
    const latest = pager.render(60)
    pager.go(-1)
    const first = pager.render(60)
    expect(first).toHaveLength(latest.length)
    expect(inside(first).indexOf("agent")).toBe(inside(latest).indexOf("agent"))
    expect(inside(latest).some((l) => /^… \d+ more lines$/.test(l))).toBe(true)
  })

  test("left and right move between turns and flash at either end", () => {
    const pager = new TurnPager(theme, () => 40, turns)
    pager.go(1)
    expect(pager.render(60).at(-1)).toContain("already at the latest turn")
    pager.clearFlash()
    pager.go(-1)
    expect(pager.current()!.key).toBe("a")
    const lines = pager.render(60)
    expect(lines[0]).toContain("messages · turn 1/2")
    expect(inside(lines)).toContain("first answer")
    expect(inside(lines)).not.toContain("first note")
    pager.go(-1)
    expect(pager.render(60).at(-1)).toContain("already at the first turn")
  })

  test("a shows all agent messages of the turn", () => {
    const pager = new TurnPager(theme, () => 40, turns)
    pager.first()
    expect(inside(pager.render(60)).some((l) => l.startsWith("agent · last of 2 messages"))).toBe(true)
    pager.toggleAll()
    const body = inside(pager.render(60))
    expect(body.some((l) => l.startsWith("agent · all 2 messages"))).toBe(true)
    expect(body).toContain("first note")
    expect(body).toContain("first answer")
  })

  test("marks turns without user or reply text", () => {
    const body = inside(new TurnPager(theme, () => 40, [turn("a", "", [], true)]).render(60))
    expect(body).toContain("(no message)")
    expect(body).toContain("(no reply text)")
  })
})
