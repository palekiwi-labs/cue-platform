import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import type { BranchTurn } from "../turn-reader/latest-turn"
import { readerHeight } from "../turn-reader/reader"

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const BORDER_Y = 2
const SECTION_ROWS = 3

/** Pager key that toggles between the turn's last agent message and all of them. */
export const ALL_KEY = "a"

interface PagerTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

function plain(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, "")
    .replace(/\t/g, "  ")
    .replace(/\r/g, "")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
}

/**
 * `text` wrapped to `width` with blank runs collapsed, in at most `rows`
 * lines; when cut, the last line says how many lines were left out.
 */
export function fitLines(text: string, width: number, rows: number): { lines: string[]; cut: number } {
  const source = plain(text).replace(/\n{3,}/g, "\n\n").trim()
  if (source === "" || rows < 1) return { lines: [], cut: 0 }
  const wrapped = source.split("\n").flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l, Math.max(1, width))))
  if (wrapped.length <= rows) return { lines: wrapped, cut: 0 }
  const kept = wrapped.slice(0, rows - 1)
  return { lines: kept, cut: wrapped.length - kept.length }
}

/** Rows of the body the user message may take, out of `body` rows. */
export function userRows(body: number): number {
  return Math.max(1, Math.floor((body - SECTION_ROWS) / 3))
}

/**
 * Fixed-height popup showing one turn of the branch at a time: the user
 * message in a fixed top section, the agent reply filling the rest. Shows
 * the turn's last agent message unless all are toggled on. Opens on the
 * latest turn.
 */
export class TurnPager {
  private at: number
  private allAgent = false
  private flash = ""

  constructor(
    private theme: PagerTheme,
    private rows: () => number,
    private turns: BranchTurn[],
  ) {
    this.at = Math.max(0, turns.length - 1)
  }

  current(): BranchTurn | undefined {
    return this.turns[this.at]
  }

  /** Show the previous or next turn; flash at either end. */
  go(direction: 1 | -1): void {
    const next = this.at + direction
    if (next < 0) return this.showFlash("already at the first turn")
    if (next >= this.turns.length) return this.showFlash("already at the latest turn")
    this.at = next
  }

  first(): void {
    this.at = 0
  }

  last(): void {
    this.at = Math.max(0, this.turns.length - 1)
  }

  /** Toggle between the turn's last agent message and all of them. */
  toggleAll(): void {
    this.allAgent = !this.allAgent
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private section(text: string, inner: number, rows: number, empty: string): string[] {
    const t = this.theme
    const { lines, cut } = fitLines(text, inner, rows)
    const body = lines.length > 0 ? lines : [t.fg("dim", empty)]
    const more = cut > 0 ? [t.fg("dim", `… ${cut} more line${cut === 1 ? "" : "s"}`)] : []
    const out = [...body, ...more]
    while (out.length < rows) out.push("")
    return out.slice(0, rows)
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const body = Math.max(SECTION_ROWS + 2, readerHeight(this.rows()) - BORDER_Y)
    const turn = this.current()
    const ask = userRows(body)
    const reply = body - SECTION_ROWS - ask
    const texts = turn?.texts ?? []
    const agentText = this.allAgent ? texts.join("\n\n") : (texts.at(-1) ?? "")
    const count = texts.length > 1
      ? t.fg("dim", this.allAgent ? ` · all ${texts.length} messages` : ` · last of ${texts.length} messages`)
      : ""
    const lines = [
      t.bold(t.fg("accent", "you")),
      ...this.section(turn?.prompt ?? "", inner, ask, "(no message)"),
      t.fg("borderMuted", "─".repeat(inner)),
      t.bold(t.fg("success", "agent")) + count,
      ...this.section(agentText, inner, reply, "(no reply text)"),
    ]

    const n = this.turns.length
    const latest = turn?.latest ? "latest turn" : "turn"
    const head = ` messages · ${latest} ${n > 0 ? this.at + 1 : 0}/${n} `
    const hints = `←→ turn · g/G first/last · ${ALL_KEY} ${this.allAgent ? "last" : "all"} · enter read · q close`
    const foot = ` ${truncateToWidth(this.flash || hints, Math.max(1, width - 6), "…")} `

    const border = (s: string) => t.fg("borderMuted", s)
    const pad = " ".repeat(PAD_X)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│") + pad + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + pad + border("│")
    }
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...lines.map(row), bottom]
  }
}
