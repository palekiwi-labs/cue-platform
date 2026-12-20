import { describe, expect, test } from "bun:test"
import { Input } from "@earendil-works/pi-tui"
import { ModalFilter } from "./modal-filter"

const make = () => new ModalFilter(new Input())

describe("ModalFilter", () => {
  test("starts in normal mode and passes keys through", () => {
    const f = make()
    expect(f.mode).toBe("normal")
    expect(f.handleInput("j")).toBe("pass")
    expect(f.value).toBe("")
  })

  test("slash enters insert mode, and keys then edit the text", () => {
    const f = make()
    expect(f.handleInput("/")).toBe("mode")
    expect(f.mode).toBe("insert")
    expect(f.handleInput("a")).toBe("changed")
    expect(f.handleInput("b")).toBe("changed")
    expect(f.value).toBe("ab")
  })

  test("i also enters insert mode", () => {
    const f = make()
    expect(f.handleInput("i")).toBe("mode")
    expect(f.mode).toBe("insert")
    f.handleInput("i")
    expect(f.value).toBe("i")
  })

  test("escape leaves insert mode and keeps the text", () => {
    const f = make()
    f.handleInput("/")
    f.handleInput("a")
    expect(f.handleInput("\x1b")).toBe("mode")
    expect(f.mode).toBe("normal")
    expect(f.value).toBe("a")
  })

  test("enter leaves insert mode and reports a submit", () => {
    const f = make()
    f.handleInput("/")
    f.handleInput("a")
    expect(f.handleInput("\r")).toBe("submit")
    expect(f.mode).toBe("normal")
    expect(f.value).toBe("a")
  })

  test("slash re-enters insert mode with the text intact", () => {
    const f = make()
    f.handleInput("/")
    f.handleInput("a")
    f.handleInput("\x1b")
    f.handleInput("/")
    f.handleInput("b")
    expect(f.value).toBe("ab")
  })

  test("a key that does not change the text reports handled", () => {
    const f = make()
    f.handleInput("/")
    expect(f.handleInput("\x1b[D")).toBe("handled")
  })

  test("clear empties the text and leaves insert mode", () => {
    const f = make()
    f.handleInput("/")
    f.handleInput("a")
    f.clear()
    expect(f.value).toBe("")
    expect(f.mode).toBe("normal")
  })

  test("modal off behaves as an always-insert input", () => {
    const f = make()
    f.modal = false
    expect(f.handleInput("a")).toBe("changed")
    expect(f.value).toBe("a")
    expect(f.handleInput("\x1b")).toBe("pass")
  })

  test("marker names the mode", () => {
    const f = make()
    expect(f.marker()).toBe("NORMAL")
    f.handleInput("/")
    expect(f.marker()).toBe("INSERT")
    f.modal = false
    expect(f.marker()).toBe("")
  })
})
