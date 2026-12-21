import { describe, expect, test } from "bun:test"
import { KeyMenu, keyMenuWidth } from "./key-menu"
import type { Binding } from "./keytable"

const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s }

describe("KeyMenu", () => {
  const setup = () => {
    const ran: string[] = []
    let closed = 0
    const bindings: Binding[] = [
      { keys: ["t"], label: "tree/flat", group: "view", run: () => ran.push("t") },
      { keys: ["]"], label: "recency up", group: "view", run: () => ran.push("]") },
    ]
    const menu = new KeyMenu(theme, "view", bindings, () => closed++)
    return { menu, bindings, ran, closed: () => closed }
  }

  test("a listed key closes the menu and runs its binding", () => {
    const s = setup()
    s.menu.handleInput("]")
    expect(s.ran).toEqual(["]"])
    expect(s.closed()).toBe(1)
  })

  test("escape closes without running; other keys are ignored", () => {
    const s = setup()
    s.menu.handleInput("x")
    expect(s.closed()).toBe(0)
    s.menu.handleInput("\x1b")
    expect(s.ran).toEqual([])
    expect(s.closed()).toBe(1)
  })

  test("renders every binding with its key", () => {
    const s = setup()
    const text = s.menu.render(keyMenuWidth(s.bindings, "view")).join("\n")
    expect(text).toContain("t  tree/flat")
    expect(text).toContain("]  recency up")
  })
})
