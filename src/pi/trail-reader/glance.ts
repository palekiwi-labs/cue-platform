import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { faint, readerHeight } from "../turn-reader/reader"
import { groupCounts, summary, toolGroup, type TrailCall } from "./calls"
import type { TrailPosition } from "./browser"

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 4

interface GlanceTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

const GROUP_COLORS: Record<string, string> = {
  bash: "syntaxKeyword",
  read: "syntaxFunction",
  edit: "warning",
  write: "syntaxString",
  other: "syntaxType",
}

function plain(text: string): string {
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, " ")
}

/**
 * Boxed list of one turn's tool calls at the turn reader's width: a line
 * of counts per tool, then one line per call led by its colour-coded
 * tool name. Failed calls show in the error colour; there is no preview.
 */
export class TrailGlance {
  private selected = 0
  private offset = 0
  private flash = ""
  private calls: TrailCall[] = []
  private all: TrailCall[] = []

  constructor(
    private theme: GlanceTheme,
    private rows: () => number,
    calls: TrailCall[],
    private position: TrailPosition,
    private errorsOnly = false,
  ) {
    this.setCalls(calls)
  }

  showTurn(calls: TrailCall[], position: TrailPosition): void {
    this.position = position
    this.setCalls(calls)
  }

  private setCalls(calls: TrailCall[]): void {
    this.all = calls
    this.calls = this.errorsOnly ? calls.filter((c) => c.isError) : calls
    this.selected = 0
    this.offset = 0
  }

  /** Toggle showing only the failed calls, keeping the highlighted call when it stays listed. */
  toggleErrors(): void {
    const call = this.current()
    this.errorsOnly = !this.errorsOnly
    this.setCalls(this.all)
    if (call) this.select(this.all.indexOf(call))
  }

  /** Whether only the failed calls are listed. */
  errors(): boolean {
    return this.errorsOnly
  }

  /** Highlight the call at `index` of the turn's calls, if it is listed. */
  select(index: number): void {
    const at = this.calls.indexOf(this.all[index]!)
    if (at >= 0) this.selected = at
  }

  /** Index of the highlighted call among the turn's calls, or -1 when none is listed. */
  index(): number {
    const call = this.current()
    return call ? this.all.indexOf(call) : -1
  }

  current(): TrailCall | undefined {
    return this.calls[this.selected]
  }

  move(delta: number): void {
    this.selected = Math.max(0, Math.min(this.calls.length - 1, this.selected + delta))
  }

  top(): void {
    this.selected = 0
  }

  bottom(): void {
    this.selected = Math.max(0, this.calls.length - 1)
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private statsLine(): string {
    const t = this.theme
    const failed = this.all.filter((c) => c.isError).length
    const parts = groupCounts(this.all).map(([group, n]) => `${t.fg(GROUP_COLORS[group]!, group)} ${n}`)
    const fail = failed > 0 ? `${t.fg("dim", " · ")}${t.fg("error", `failed ${failed}`)}` : ""
    return parts.join(t.fg("dim", " · ")) + fail
  }

  private callLine(call: TrailCall, at: number, inner: number, labelWidth: number): string {
    const t = this.theme
    const label = t.fg(GROUP_COLORS[toolGroup(call)]!, call.name.padEnd(labelWidth))
    const selected = at === this.selected
    const text = truncateToWidth(plain(summary(call)), Math.max(1, inner - labelWidth - 3), "…")
    const styled = call.isError ? t.fg("error", text) : call.output === undefined ? t.fg("dim", text) : text
    const gutter = selected ? t.fg("accent", "› ") : "  "
    if (!selected) return faint(`${gutter}${label} ${styled}`)
    return `${gutter}${t.bold(label)} ${t.bold(styled)}`
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const viewport = Math.max(1, readerHeight(this.rows()) - CHROME_Y)
    const labelWidth = Math.min(16, Math.max(4, ...this.calls.map((c) => c.name.length)))
    const body = this.calls.length > 0
      ? this.calls.map((c, i) => this.callLine(c, i, inner, labelWidth))
      : [t.fg("dim", "no failed calls in this turn")]
    if (this.selected < this.offset) this.offset = this.selected
    if (this.selected >= this.offset + viewport) this.offset = this.selected - viewport + 1
    const shown = body.slice(this.offset, this.offset + viewport)

    const p = this.position
    const turn = p.total < 2 ? (p.latest ? "latest turn" : "turn") : `${p.latest ? "latest turn" : "turn"} ${p.index + 1}/${p.total}`
    const n = this.all.length
    const count = this.errorsOnly ? `${this.calls.length} failed of ${n}` : `${n}`
    const head = ` trail · ${turn} · ${count} call${n === 1 ? "" : "s"} `
    const scroll = body.length > viewport ? `${this.offset + 1}-${this.offset + shown.length}/${body.length} · ` : ""
    const hints = `${scroll}←→ turn · ↑↓ call · y copy · e errors · enter browse · tab text · q close`
    const foot = ` ${truncateToWidth(this.flash || hints, Math.max(1, width - 6), "…")} `

    const border = (s: string) => t.fg("borderMuted", s)
    const pad = " ".repeat(PAD_X)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│") + pad + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + pad + border("│")
    }
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, row(this.statsLine()), row(""), ...shown.map(row), bottom]
  }
}
