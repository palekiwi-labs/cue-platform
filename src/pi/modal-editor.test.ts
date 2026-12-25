import { describe, expect, test } from "bun:test"
import type { AutocompleteProvider } from "@earendil-works/pi-tui"
import { BAR_CURSOR, BLOCK_CURSOR, DEFAULT_CURSOR, ModalMainEditor, isTextInput } from "./modal-editor"

const id = (s: string) => s
const keybindings = { matches: () => false } as never

function editor() {
  const written: string[] = []
  let hardware = false
  const tui = {
    terminal: { rows: 40, columns: 80, write: (s: string) => written.push(s) },
    requestRender: () => {},
    getShowHardwareCursor: () => hardware,
    setShowHardwareCursor: (on: boolean) => { hardware = on },
  } as never
  const e = new ModalMainEditor(tui, { borderColor: id, selectList: { selectedPrefix: id, selectedText: id, description: id, scrollInfo: id, noMatch: id } } as never, keybindings)
  const submitted: string[] = []
  e.onSubmit = (text) => submitted.push(text)
  return { e, submitted, written, hardware: () => hardware }
}

const type = (e: ModalMainEditor, text: string) => [...text].forEach((ch) => e.handleInput(ch))

describe("isTextInput", () => {
  test("printable keys and chunks are text", () => {
    expect(isTextInput("a")).toBe(true)
    expect(isTextInput("ab")).toBe(true)
    expect(isTextInput("é")).toBe(true)
    expect(isTextInput("\x7f")).toBe(true)
    expect(isTextInput("\x1b[97u")).toBe(true)
    expect(isTextInput("\x1b[97;2u")).toBe(true)
  })
  test("control chords and arrows are not", () => {
    expect(isTextInput("\x07")).toBe(false)
    expect(isTextInput("\r")).toBe(false)
    expect(isTextInput("\x1b[A")).toBe(false)
    expect(isTextInput("\x1b[103;5u")).toBe(false)
    expect(isTextInput("\x1b[97;3u")).toBe(false)
  })
})

describe("ModalMainEditor", () => {
  test("starts in normal mode and swallows text", () => {
    const { e } = editor()
    expect(e.mode).toBe("normal")
    type(e, "hello")
    expect(e.getText()).toBe("")
  })

  test("swallows a bracketed paste in normal mode, also across chunks", () => {
    const { e } = editor()
    e.handleInput("\x1b[200~some ")
    e.handleInput("i text")
    e.handleInput("\x1b[201~")
    expect(e.getText()).toBe("")
    expect(e.mode).toBe("normal")
  })

  test("i enters insert mode, escape returns, text is kept", () => {
    const { e } = editor()
    e.handleInput("i")
    expect(e.mode).toBe("insert")
    type(e, "hi")
    e.handleInput("\x1b")
    expect(e.mode).toBe("normal")
    type(e, "xyz")
    expect(e.getText()).toBe("hi")
  })

  test("i in the kitty encoding enters insert mode", () => {
    const { e } = editor()
    e.handleInput("\x1b[105u")
    expect(e.mode).toBe("insert")
  })

  test("enter submits from normal mode", () => {
    const { e, submitted } = editor()
    e.handleInput("i")
    type(e, "draft")
    e.handleInput("\x1b")
    e.handleInput("\r")
    expect(submitted).toEqual(["draft"])
  })

  test("submitting in insert mode returns to normal mode", () => {
    const { e, submitted } = editor()
    e.handleInput("i")
    type(e, "go")
    e.handleInput("\r")
    expect(submitted).toEqual(["go"])
    expect(e.mode).toBe("normal")
  })

  test("escape with autocomplete open closes the menu and stays in insert", async () => {
    const { e } = editor()
    const provider: AutocompleteProvider = {
      getSuggestions: async () => ({ items: [{ value: "help", label: "help" }], prefix: "/" }),
      applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
    }
    e.setAutocompleteProvider(provider)
    e.handleInput("i")
    e.handleInput("/")
    await new Promise((r) => setTimeout(r, 50))
    expect(e.isShowingAutocomplete()).toBe(true)
    e.handleInput("\x1b")
    expect(e.isShowingAutocomplete()).toBe(false)
    expect(e.mode).toBe("insert")
    e.handleInput("\x1b")
    expect(e.mode).toBe("normal")
  })

  test("thin bar cursor in normal mode, pi's cursor in insert mode", () => {
    const { e, written, hardware } = editor()
    e.render(40)
    expect(written).toEqual([BAR_CURSOR])
    expect(hardware()).toBe(true)
    e.handleInput("i")
    expect(written.at(-1)).toBe(BLOCK_CURSOR)
    expect(hardware()).toBe(false)
    e.handleInput("\x1b")
    expect(written.at(-1)).toBe(BAR_CURSOR)
    e.render(40)
    expect(written.filter((w) => w === BAR_CURSOR)).toHaveLength(2)
  })

  test("releasing restores pi's setting and the default shape", () => {
    const { e, written, hardware } = editor()
    e.render(40)
    e.releaseCursor()
    expect(written.at(-1)).toBe(DEFAULT_CURSOR)
    expect(hardware()).toBe(false)
  })

  test("mode marker in the bottom border", () => {
    const { e } = editor()
    expect(e.render(40).at(-1)).toContain("NORMAL")
    e.handleInput("i")
    expect(e.render(40).at(-1)).toContain("INSERT")
  })
})
