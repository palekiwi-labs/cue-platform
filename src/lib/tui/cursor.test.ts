import { describe, expect, test } from "bun:test"
import { centeredWindow, ListCursor, moveIndex, restoreIndex } from "./cursor"

describe("moveIndex", () => {
  test("clamps without wrap", () => {
    expect(moveIndex(0, 5, -1)).toBe(0)
    expect(moveIndex(4, 5, 3)).toBe(4)
    expect(moveIndex(1, 5, 2)).toBe(3)
  })

  test("wraps on single steps", () => {
    expect(moveIndex(0, 5, -1, true)).toBe(4)
    expect(moveIndex(4, 5, 1, true)).toBe(0)
  })

  test("empty list stays at zero", () => {
    expect(moveIndex(3, 0, 1)).toBe(0)
    expect(moveIndex(3, 0, 1, true)).toBe(0)
  })

  test("infinite delta jumps to the ends", () => {
    expect(moveIndex(2, 5, Infinity)).toBe(4)
    expect(moveIndex(2, 5, -Infinity)).toBe(0)
  })
})

describe("centeredWindow", () => {
  test("keeps the selection in the middle", () => {
    expect(centeredWindow(100, 50, 10)).toEqual([45, 55])
  })

  test("clamps at both ends", () => {
    expect(centeredWindow(100, 0, 10)).toEqual([0, 10])
    expect(centeredWindow(100, 99, 10)).toEqual([90, 100])
  })

  test("short list shows everything", () => {
    expect(centeredWindow(3, 1, 10)).toEqual([0, 3])
  })
})

describe("restoreIndex", () => {
  const rows = ["a", "b", "c", "d"]
  test("finds the same id", () => {
    expect(restoreIndex(rows, (r) => r, "c", 0)).toBe(2)
  })

  test("falls back to the previous position, clamped", () => {
    expect(restoreIndex(rows, (r) => r, "gone", 9)).toBe(3)
    expect(restoreIndex(rows, (r) => r, undefined, 1)).toBe(1)
  })

  test("empty list gives zero", () => {
    expect(restoreIndex([], (r: string) => r, "x", 4)).toBe(0)
  })
})

describe("ListCursor", () => {
  test("moves and reports the window", () => {
    const c = new ListCursor()
    c.count = 20
    c.height = 5
    c.move(1)
    c.move(1)
    expect(c.selected).toBe(2)
    expect(c.window()).toEqual([0, 5])
    c.move(Infinity)
    expect(c.selected).toBe(19)
    expect(c.window()).toEqual([15, 20])
  })

  test("page moves by height minus one", () => {
    const c = new ListCursor()
    c.count = 20
    c.height = 5
    c.page(1)
    expect(c.selected).toBe(4)
    c.page(-1)
    expect(c.selected).toBe(0)
  })

  test("shrinking the list clamps the selection", () => {
    const c = new ListCursor()
    c.count = 10
    c.selected = 8
    c.setCount(3)
    expect(c.selected).toBe(2)
    c.setCount(0)
    expect(c.selected).toBe(0)
  })
})
