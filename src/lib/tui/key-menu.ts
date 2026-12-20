import { type Component, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { type Binding, findBinding, keyName } from "./keytable"

interface MenuTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/**
 * Popup of single-key actions: a listed key closes the popup and runs its
 * binding, escape closes it without running anything.
 */
export class KeyMenu implements Component {
  constructor(
    private theme: MenuTheme,
    private title: string,
    private bindings: Binding<any>[],
    private close: () => void,
  ) {}

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "escape")) return this.close()
    const hit = findBinding(this.bindings, data)
    if (!hit) return
    this.close()
    hit.run!()
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - 4)
    const shown = this.bindings.filter((b) => !b.hidden)
    const keyWidth = Math.max(0, ...shown.map((b) => visibleWidth(keyName(b))))
    const body = shown.map((b) => {
      const k = keyName(b)
      return t.fg("warning", k) + " ".repeat(keyWidth - visibleWidth(k) + 2) + t.fg("muted", b.label)
    })
    const border = (s: string) => t.fg("border", s)
    const head = ` ${this.title} `
    const foot = " esc close "
    const top = border("╭─") + t.fg("accent", t.bold(head)) +
      border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) +
      t.fg("dim", foot) + border("─╯")
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│ ") + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + border(" │")
    }
    return [top, ...body.map(row), bottom].map((l) => truncateToWidth(l, width))
  }
}

/** Width of the boxed menu for these bindings. */
export function keyMenuWidth(bindings: Binding<any>[], title: string): number {
  const shown = bindings.filter((b) => !b.hidden)
  const keyWidth = Math.max(0, ...shown.map((b) => visibleWidth(keyName(b))))
  const labelWidth = Math.max(0, ...shown.map((b) => visibleWidth(b.label)))
  return Math.max(keyWidth + 2 + labelWidth, visibleWidth(title) + 2, 11) + 4
}
