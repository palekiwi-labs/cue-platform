/**
 * Key tables for pickers: one list of bindings drives key dispatch, the
 * short hint line and the ctrl+/ help popup, so the three cannot drift.
 */

import { type Component, type KeyId, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"

export type KeyGroup = "navigate" | "act" | "view" | "copy"

export const GROUPS: KeyGroup[] = ["navigate", "act", "view", "copy"]

export type Mode = "normal" | "insert"

export interface Binding<Menu extends string = string> {
  /** matchesKey ids; empty for display-only rows handled elsewhere. */
  keys: KeyId[]
  /** Shown instead of keys[0] when set (e.g. "ctrl+up/down"). */
  display?: string
  label: string
  group: KeyGroup
  /** Listed in the short hint line. */
  hint?: boolean
  /** Listed in this section of the item-actions menu. */
  menu?: Menu
  /** Dispatched but not listed in help or menus (an alias of a listed binding). */
  hidden?: boolean
  /** Mode the binding runs in; absent means every mode. */
  mode?: Mode
  run?: () => void
}

/**
 * ctrl+/ arrives as itself only under the kitty / csi-u protocols; legacy
 * terminals and tmux without extended-keys send 0x1f, which pi-tui
 * reports as ctrl+_ (and ctrl+-).
 */
export const HELP_KEYS: KeyId[] = ["ctrl+/", "ctrl+_"]

export const keyName = (b: Binding<any>): string => b.display ?? b.keys[0] ?? ""

/**
 * The first binding with a run handler whose keys match data. When `mode`
 * is given, bindings pinned to another mode are skipped.
 */
export function findBinding<B extends Binding<any>>(bindings: B[], data: string, mode?: Mode): B | undefined {
  return bindings.find((b) => b.run && (!mode || !b.mode || b.mode === mode) && b.keys.some((k) => matchesKey(data, k)))
}

export function hintText(bindings: Binding<any>[]): string {
  return bindings
    .filter((b) => b.hint)
    .map((b) => `${keyName(b)} ${b.label}`)
    .join(" • ")
}

interface Block {
  group: KeyGroup
  rows: Binding<any>[]
}

/**
 * Lay groups out as blocks in columns: each block is a heading plus its
 * rows; blocks go to the currently shortest column. Returns plain
 * (unstyled) cells so the caller decides colours.
 */
export function layoutHelp(
  bindings: Binding<any>[],
  maxWidth: number,
): { columns: Block[][]; colWidths: number[] } {
  const blocks: Block[] = GROUPS.map((group) => ({
    group,
    rows: bindings.filter((b) => b.group === group && !b.hidden),
  })).filter((b) => b.rows.length > 0)
  const colWidth = Math.max(0, ...blocks.map(blockWidth))
  const gap = 4
  const fit = Math.max(1, Math.floor((maxWidth + gap) / (colWidth + gap)))
  const n = Math.max(1, Math.min(fit, blocks.length))
  const columns: Block[][] = Array.from({ length: n }, () => [])
  const heights = new Array(n).fill(0)
  for (const block of blocks) {
    const i = heights.indexOf(Math.min(...heights))
    columns[i]!.push(block)
    heights[i] += block.rows.length + (heights[i] > 0 ? 2 : 1)
  }
  return { columns, colWidths: columns.map((c) => Math.max(0, ...c.map(blockWidth))) }
}

/** Width of a block's key column: its own widest key, not the table's. */
export function blockKeyWidth(block: Block): number {
  return Math.max(0, ...block.rows.map((b) => visibleWidth(keyName(b))))
}

function blockWidth(block: Block): number {
  return Math.max(visibleWidth(block.group), blockKeyWidth(block) + 2 + Math.max(0, ...block.rows.map((b) => visibleWidth(b.label))))
}

interface HelpTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/** Popup listing a key table, shown over the picker with tui.showOverlay. */
export class KeyHelp implements Component {
  private scroll = 0

  constructor(
    private theme: HelpTheme,
    private title: string,
    private bindings: Binding<any>[],
    private close: () => void,
    private maxRows: () => number,
  ) {}

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || HELP_KEYS.some((k) => matchesKey(data, k))) return this.close()
    if (matchesKey(data, "up") || matchesKey(data, "ctrl+p")) this.scroll = Math.max(0, this.scroll - 1)
    else if (matchesKey(data, "down") || matchesKey(data, "ctrl+n")) this.scroll++
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - 4)
    const { columns, colWidths } = layoutHelp(this.bindings, inner)
    const cols = columns.map((blocks) => {
      const lines: string[] = []
      for (const block of blocks) {
        if (lines.length) lines.push("")
        lines.push(t.fg("accent", block.group))
        const keyWidth = blockKeyWidth(block)
        for (const b of block.rows) {
          const k = keyName(b)
          const pad = keyWidth - visibleWidth(k)
          const leader = pad > 0 ? " " + t.fg("dim", "·".repeat(pad)) + " " : "  "
          lines.push(t.fg("warning", k) + leader + t.fg("muted", b.label))
        }
      }
      return lines
    })
    const height = Math.max(...cols.map((c) => c.length))
    const body: string[] = []
    for (let r = 0; r < height; r++) {
      body.push(cols.map((c, ci) => {
        const cell = c[r] ?? ""
        return cell + " ".repeat(Math.max(0, colWidths[ci]! - visibleWidth(cell)))
      }).join("    "))
    }
    const room = Math.max(1, this.maxRows() - 4)
    this.scroll = Math.max(0, Math.min(this.scroll, body.length - room))
    const shown = body.slice(this.scroll, this.scroll + room)
    const more = body.length > room ? ` ${this.scroll + shown.length}/${body.length}` : ""

    const border = (s: string) => t.fg("border", s)
    const head = ` ${this.title} `
    const foot = ` esc close${more} `
    const top = border("╭─") + t.fg("accent", t.bold(head)) +
      border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) +
      t.fg("dim", foot) + border("─╯")
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│ ") + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + border(" │")
    }
    return [top, ...shown.map(row), bottom].map((l) => truncateToWidth(l, width))
  }
}

/** Width a popup needs for these bindings, capped to the terminal. */
export function helpWidth(bindings: Binding<any>[], termWidth: number): number {
  const max = Math.max(20, termWidth - 4)
  const { columns, colWidths } = layoutHelp(bindings, max - 4)
  const title = 20
  const body = colWidths.reduce((n, w) => n + w, 0) + (columns.length - 1) * 4
  return Math.min(max, Math.max(title, body) + 4)
}
