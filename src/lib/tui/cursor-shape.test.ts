import { describe, expect, test } from "bun:test"
import { BAR_CURSOR, BLOCK_CURSOR, CursorShape, DEFAULT_CURSOR } from "./cursor-shape"

export function fakeHost(show = false) {
  const host = {
    written: [] as string[],
    show,
    terminal: { write: (d: string) => host.written.push(d) },
    getShowHardwareCursor: () => host.show,
    setShowHardwareCursor: (on: boolean) => {
      host.show = on
    },
  }
  return host
}

describe("CursorShape", () => {
  test("bar while editing, block after, hardware setting restored", () => {
    const host = fakeHost(false)
    const c = new CursorShape(host)
    c.set(true)
    expect(host.written).toEqual([BAR_CURSOR])
    expect(host.show).toBe(true)
    c.set(true)
    expect(host.written).toEqual([BAR_CURSOR])
    c.set(false)
    expect(host.written).toEqual([BAR_CURSOR, BLOCK_CURSOR])
    expect(host.show).toBe(false)
  })

  test("leaving keeps a hardware cursor the user had on", () => {
    const host = fakeHost(true)
    const c = new CursorShape(host)
    c.set(true)
    c.set(false)
    expect(host.show).toBe(true)
  })

  test("not editing writes nothing", () => {
    const host = fakeHost()
    new CursorShape(host).set(false)
    expect(host.written).toEqual([])
  })

  test("release while editing restores block and setting", () => {
    const host = fakeHost(false)
    const c = new CursorShape(host)
    c.set(true)
    c.release()
    expect(host.written).toEqual([BAR_CURSOR, BLOCK_CURSOR])
    expect(host.show).toBe(false)
    expect(c.editing).toBe(false)
    c.release()
    expect(host.written).toEqual([BAR_CURSOR, BLOCK_CURSOR])
  })

  test("release on exit restores the terminal default shape", () => {
    const host = fakeHost(false)
    const c = new CursorShape(host)
    c.set(true)
    c.release(true)
    expect(host.written).toEqual([BAR_CURSOR, DEFAULT_CURSOR])
    expect(host.show).toBe(false)
  })
})
