import { describe, expect, test } from "bun:test"
import { type AutocompleteProvider, stripTerminalSequences as stripAnsi, visibleWidth } from "@earendil-works/pi-tui"
import { mainViewKeys, registerMainViewKey } from "./lib/main-view-keys"
import { BAR_CURSOR, BLOCK_CURSOR, DEFAULT_CURSOR } from "../lib/tui/cursor-shape"
import { ModalMainEditor, isTextInput, mainViewBindings, quit } from "./modal-editor"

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

  test("/ enters insert mode and types the slash", () => {
    const { e } = editor()
    e.handleInput("/")
    expect(e.mode).toBe("insert")
    type(e, "help")
    expect(e.getText()).toBe("/help")
  })

  test("/ in the kitty encoding enters insert mode and types the slash", () => {
    const { e } = editor()
    e.handleInput("\x1b[47u")
    expect(e.mode).toBe("insert")
    expect(e.getText()).toBe("/")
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

  test("block cursor in normal mode, thin bar in insert mode", () => {
    const { e, written, hardware } = editor()
    e.render(40)
    expect(written).toEqual([])
    e.handleInput("i")
    expect(written).toEqual([BAR_CURSOR])
    expect(hardware()).toBe(true)
    e.render(40)
    expect(written).toHaveLength(1)
    e.handleInput("\x1b")
    expect(written.at(-1)).toBe(BLOCK_CURSOR)
    expect(hardware()).toBe(false)
  })

  test("releasing restores pi's setting and the default shape", () => {
    const { e, written, hardware } = editor()
    e.handleInput("i")
    e.releaseCursor()
    expect(written.at(-1)).toBe(DEFAULT_CURSOR)
    expect(hardware()).toBe(false)
  })

  test("mode marker in the top border", () => {
    const { e } = editor()
    expect(e.render(40)[0]).toContain("NORMAL")
    expect(e.render(40).at(-1)).not.toContain("NORMAL")
    e.handleInput("i")
    expect(e.render(40)[0]).toContain("INSERT")
  })

  test("mode marker sits at the left of the top border", () => {
    const { e } = editor()
    const line = stripAnsi(e.render(40)[0]!)
    expect(line.startsWith("── NORMAL ")).toBe(true)
    expect(visibleWidth(line)).toBe(40)
  })

  test("normal-mode letters run registered main-view keys with the context", () => {
    mainViewKeys().clear()
    const ran: string[] = []
    registerMainViewKey({ key: "c", label: "contexts", group: "view", run: (ctx) => ran.push(`c:${(ctx as never as { id: string }).id}`) })
    registerMainViewKey({ key: "shift+t", label: "tasks", group: "view", run: () => ran.push("T") })
    registerMainViewKey({ key: "t", label: "turn reader", group: "view", run: () => ran.push("t") })
    const { e } = editor()
    e.context = { id: "ctx" } as never
    e.handleInput("c")
    e.handleInput("T")
    e.handleInput("t")
    expect(ran).toEqual(["c:ctx", "T", "t"])
    e.handleInput("i")
    e.handleInput("c")
    expect(ran).toHaveLength(3)
    expect(e.getText()).toBe("c")
    mainViewKeys().clear()
  })

  test("e runs pi's external editor action", () => {
    const { e } = editor()
    let external = 0
    e.onAction("app.editor.external", () => external++)
    e.handleInput("e")
    expect(external).toBe(1)
    expect(e.mode).toBe("normal")
  })

  test("q shuts down when idle", async () => {
    const { e } = editor()
    let shutdown = 0
    e.context = { isIdle: () => true, shutdown: () => shutdown++ } as never
    e.handleInput("q")
    await Promise.resolve()
    expect(shutdown).toBe(1)
  })

  test("? opens the help popup", () => {
    const { e } = editor()
    let opened = 0
    e.context = { ui: { custom: async () => { opened++ } } } as never
    e.handleInput("?")
    expect(opened).toBe(1)
    expect(e.getText()).toBe("")
  })
})

describe("quit", () => {
  const ctx = (idle: boolean, answer: boolean) => {
    const calls: string[] = []
    return {
      calls,
      ctx: {
        isIdle: () => idle,
        shutdown: () => calls.push("shutdown"),
        ui: { confirm: async () => { calls.push("confirm"); return answer } },
      } as never,
    }
  }
  test("asks while the agent works, quits on yes", async () => {
    const c = ctx(false, true)
    await quit(c.ctx)
    expect(c.calls).toEqual(["confirm", "shutdown"])
  })
  test("stays on no", async () => {
    const c = ctx(false, false)
    await quit(c.ctx)
    expect(c.calls).toEqual(["confirm"])
  })
  test("quits at once when idle", async () => {
    const c = ctx(true, false)
    await quit(c.ctx)
    expect(c.calls).toEqual(["shutdown"])
  })
})

describe("mainViewBindings", () => {
  test("lists the editor's keys and registered keys, capitals displayed as letters", () => {
    mainViewKeys().clear()
    registerMainViewKey({ key: "shift+t", label: "tasks", group: "view", run: () => {} })
    const bindings = mainViewBindings()
    expect(bindings.map((b) => b.label)).toEqual(["insert", "command", "external editor", "submit", "quit", "help", "tasks"])
    expect(bindings.at(-1)?.display).toBe("T")
    mainViewKeys().clear()
  })
})
