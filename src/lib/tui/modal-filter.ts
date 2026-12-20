import { type Input, matchesKey } from "@earendil-works/pi-tui"
import type { Mode } from "./keytable"

/**
 * What a key did:
 * - pass: not consumed; the caller dispatches it (normal-mode bindings, or
 *   escape when not editing)
 * - changed: the filter text changed
 * - handled: consumed without changing the text
 * - mode: switched between normal and insert
 * - submit: enter in insert mode; back to normal, the caller selects the
 *   first match
 */
export type FilterResult = "pass" | "changed" | "handled" | "mode" | "submit"

/**
 * Mode layer over a single-line pi-tui Input. In normal mode the text
 * stays active but receives no keys, so the view's bindings can use plain
 * letters; `/` enters insert mode, where keys edit the text.
 */
export class ModalFilter {
  mode: Mode = "normal"
  /** When false the filter is always editing, as an unmodal Input. */
  modal = true

  constructor(readonly input: Input) {
    input.focused = true
  }

  get value(): string {
    return this.input.getValue()
  }

  get editing(): boolean {
    return !this.modal || this.mode === "insert"
  }

  handleInput(data: string): FilterResult {
    if (!this.editing) {
      if (data !== "/") return "pass"
      this.mode = "insert"
      return "mode"
    }
    if (this.modal) {
      if (matchesKey(data, "escape")) {
        this.mode = "normal"
        return "mode"
      }
      if (matchesKey(data, "enter")) {
        this.mode = "normal"
        return "submit"
      }
    }
    if (!this.modal && matchesKey(data, "escape")) return "pass"
    const before = this.value
    this.input.handleInput(data)
    return this.value !== before ? "changed" : "handled"
  }

  clear(): void {
    this.input.setValue("")
    this.mode = "normal"
  }

  /** Short mode label for the filter line; empty when not modal. */
  marker(): string {
    if (!this.modal) return ""
    return this.mode === "normal" ? "NORMAL" : "INSERT"
  }
}
