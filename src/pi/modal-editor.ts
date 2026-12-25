import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent"
import { type Binding, helpWidth, KeyHelp } from "../lib/tui/keytable"
import { mainViewKeys } from "./lib/main-view-keys"
import { type KeyId, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"

export type EditorMode = "normal" | "insert"

export const INSERT_KEY: KeyId = "i"
export const COMMAND_KEY: KeyId = "/"
export const EXTERNAL_EDITOR_KEY: KeyId = "e"
export const QUIT_KEY: KeyId = "q"
export const HELP_KEY: KeyId = "?"

const PASTE_START = "\x1b[200~"
const PASTE_END = "\x1b[201~"
const KITTY_KEY = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::\d+)?)?(?:;[\d:]+)?u$/
const SHIFT = 1
export const BAR_CURSOR = "\x1b[6 q"
export const BLOCK_CURSOR = "\x1b[2 q"
export const DEFAULT_CURSOR = "\x1b[0 q"

function isKittyPrintable(data: string): boolean {
  const match = KITTY_KEY.exec(data)
  if (!match) return false
  const code = Number(match[1])
  const modifiers = Number(match[2] ?? 1) - 1
  return code >= 32 && code !== 127 && (code < 57344 || code > 63743) && (modifiers & ~SHIFT) === 0
}

/** True when input would change the prompt text: printable keys, text chunks, backspace, delete. */
export function isTextInput(data: string): boolean {
  if (isKittyPrintable(data)) return true
  if (data === "\x7f" || data === "\x08") return true
  if (matchesKey(data, "backspace") || matchesKey(data, "delete")) return true
  if (data.startsWith("\x1b")) return false
  return [...data].some((ch) => ch.charCodeAt(0) >= 32)
}

/**
 * Main editor with vim-style modes. Normal mode swallows text input and keeps
 * submit and control chords; insert mode is pi's editor unchanged.
 */
export class ModalMainEditor extends CustomEditor {
  mode: EditorMode = "normal"
  /** Context handed to main-view key handlers; set by the extension that installs the editor. */
  context?: ExtensionContext
  private swallowingPaste = false
  private barCursor = false
  private hardwareCursorBefore = false

  render(width: number): string[] {
    this.updateCursor()
    return super.render(width)
  }

  handleInput(data: string): void {
    if (this.mode === "insert") return this.handleInsert(data)
    this.handleNormal(data)
  }

  private handleInsert(data: string): void {
    if (matchesKey(data, "escape") && !this.isShowingAutocomplete()) {
      this.setMode("normal")
      return
    }
    const before = this.getText()
    super.handleInput(data)
    if (matchesKey(data, "enter") && before.trim() !== "" && this.getText() === "") this.setMode("normal")
  }

  private handleNormal(data: string): void {
    if (this.swallowingPaste || data.includes(PASTE_START)) {
      this.swallowingPaste = !data.includes(PASTE_END)
      return
    }
    if (matchesKey(data, INSERT_KEY)) {
      this.setMode("insert")
      return
    }
    if (matchesKey(data, COMMAND_KEY)) {
      this.setMode("insert")
      super.handleInput(data)
      return
    }
    if (matchesKey(data, EXTERNAL_EDITOR_KEY)) {
      this.actionHandlers.get("app.editor.external")?.()
      return
    }
    if (matchesKey(data, QUIT_KEY)) {
      if (this.context) void quit(this.context)
      return
    }
    if (data === HELP_KEY) {
      if (this.context) void showHelp(this.context)
      return
    }
    const binding = [...mainViewKeys().values()].find((k) => matchesKey(data, k.key))
    if (binding) {
      if (this.context) void binding.run(this.context)
      return
    }
    if (isTextInput(data)) return
    super.handleInput(data)
  }

  setMode(mode: EditorMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.updateCursor()
    this.tui.requestRender()
  }

  /** Insert mode shows the terminal cursor as a thin bar; normal mode restores pi's block cursor. */
  private updateCursor(): void {
    const want = this.mode === "insert"
    if (want === this.barCursor) return
    this.barCursor = want
    if (want) this.hardwareCursorBefore = this.tui.getShowHardwareCursor()
    this.tui.setShowHardwareCursor(want ? true : this.hardwareCursorBefore)
    this.tui.terminal.write(want ? BAR_CURSOR : BLOCK_CURSOR)
  }

  /** Restores pi's cursor setting and the terminal's default cursor shape. */
  releaseCursor(): void {
    if (this.barCursor) this.tui.setShowHardwareCursor(this.hardwareCursorBefore)
    this.barCursor = false
    this.tui.terminal.write(DEFAULT_CURSOR)
  }

  protected renderBottomBorder(width: number, hiddenLineCount: number): string {
    const border = super.renderBottomBorder(width, hiddenLineCount)
    const label = this.mode === "normal" ? " NORMAL " : " INSERT "
    if (width < visibleWidth(label) + 4) return border
    return truncateToWidth(border, width - visibleWidth(label) - 2, "") + label + this.borderColor("──")
  }
}

const displayKey = (key: string): string => /^shift\+[a-z]$/.test(key) ? key.slice(-1).toUpperCase() : key

/** The main view's normal-mode keys: the editor's own, then those registered by extensions. */
export function mainViewBindings(): Binding[] {
  const own: Binding[] = [
    { keys: [INSERT_KEY], label: "insert", group: "act" },
    { keys: [COMMAND_KEY], label: "command", group: "act" },
    { keys: [EXTERNAL_EDITOR_KEY], label: "external editor", group: "act" },
    { keys: ["enter"], label: "submit", group: "act" },
    { keys: [QUIT_KEY], label: "quit", group: "act" },
    { keys: [HELP_KEY as KeyId], label: "help", group: "view" },
  ]
  const registered = [...mainViewKeys().values()].map((k): Binding => ({
    keys: [k.key],
    display: displayKey(k.key),
    label: k.label,
    group: k.group,
  }))
  return [...own, ...registered]
}

/** Quit pi, asking first while the agent is still working. */
export async function quit(ctx: ExtensionContext): Promise<void> {
  if (!ctx.isIdle() && !(await ctx.ui.confirm("Quit pi?", "The agent is still working."))) return
  ctx.shutdown()
}

async function showHelp(ctx: ExtensionContext): Promise<void> {
  const bindings = mainViewBindings()
  await ctx.ui.custom<void>(
    (tui, theme, _kb, done) => new KeyHelp(theme, "keys: main view", bindings, () => done(), () => tui.terminal.rows),
    {
      overlay: true,
      overlayOptions: () => ({ anchor: "center", width: helpWidth(bindings, process.stdout.columns || 80) }),
    },
  )
}

export function registerModalEditor(pi: ExtensionAPI): void {
  let current: ModalMainEditor | undefined
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return
    ctx.ui.setEditorComponent((tui, theme, keybindings) => {
      current?.releaseCursor()
      current = new ModalMainEditor(tui, theme, keybindings)
      current.context = ctx
      return current
    })
  })
  pi.on("session_shutdown", () => {
    current?.releaseCursor()
    current = undefined
  })
}
