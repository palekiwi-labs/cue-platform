import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { type KeyId, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"

export type EditorMode = "normal" | "insert"

export const INSERT_KEY: KeyId = "i"

const PASTE_START = "\x1b[200~"
const PASTE_END = "\x1b[201~"
const KITTY_KEY = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::\d+)?)?(?:;[\d:]+)?u$/
const SHIFT = 1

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
  private swallowingPaste = false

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
    if (isTextInput(data)) return
    super.handleInput(data)
  }

  setMode(mode: EditorMode): void {
    if (this.mode === mode) return
    this.mode = mode
    this.tui.requestRender()
  }

  protected renderBottomBorder(width: number, hiddenLineCount: number): string {
    const border = super.renderBottomBorder(width, hiddenLineCount)
    const label = this.mode === "normal" ? " NORMAL " : " INSERT "
    if (width < visibleWidth(label) + 4) return border
    return truncateToWidth(border, width - visibleWidth(label) - 2, "") + label + this.borderColor("──")
  }
}

export function registerModalEditor(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return
    ctx.ui.setEditorComponent((tui, theme, keybindings) => new ModalMainEditor(tui, theme, keybindings))
  })
}
