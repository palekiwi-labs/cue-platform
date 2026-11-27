import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import { commandText, summary, type TrailCall } from "./calls"

/** Share of the inner height the call list takes. */
export const LIST_SHARE = 0.35

export const COPY_COMMAND_KEY = "y"
export const COPY_OUTPUT_KEY = "Y"
export const ERRORS_KEY = "e"
export const PREV_TURN_KEY = "left"
export const NEXT_TURN_KEY = "right"

interface ReaderTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/** Position of the displayed turn in the branch. */
export interface TrailPosition {
  index: number
  total: number
  latest: boolean
}

function plain(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, "")
    .replace(/\t/g, "  ")
    .replace(/\r/g, "")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
}

function duration(ms: number | undefined): string {
  if (ms === undefined) return ""
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** Full-screen view of the tool calls of one turn: a call list above the selected call's detail. */
export class TrailBrowser {
  private calls: TrailCall[] = []
  private all: TrailCall[] = []
  private selected = 0
  private listTop = 0
  private detailTop = 0
  private flash = ""

  constructor(
    private theme: ReaderTheme,
    private rows: () => number,
    private position: TrailPosition,
    calls: TrailCall[],
    selected = 0,
    private errorsOnly = false,
  ) {
    this.setCalls(calls)
    const at = this.calls.indexOf(calls[selected]!)
    if (at >= 0) this.move(at)
  }

  /** Whether only the failed calls are listed. */
  errors(): boolean {
    return this.errorsOnly
  }

  showTurn(calls: TrailCall[], position: TrailPosition): void {
    this.position = position
    this.setCalls(calls)
  }

  private setCalls(calls: TrailCall[]): void {
    this.all = calls
    this.calls = this.errorsOnly ? calls.filter((c) => c.isError) : calls
    this.selected = 0
    this.listTop = 0
    this.detailTop = 0
  }

  toggleErrors(): void {
    this.errorsOnly = !this.errorsOnly
    this.setCalls(this.all)
  }

  current(): TrailCall | undefined {
    return this.calls[this.selected]
  }

  move(delta: number): void {
    const next = Math.max(0, Math.min(this.calls.length - 1, this.selected + delta))
    if (next !== this.selected) this.detailTop = 0
    this.selected = Math.max(0, next)
  }

  top(): void {
    this.move(-this.calls.length)
  }

  bottom(): void {
    this.move(this.calls.length)
  }

  scrollDetail(delta: number): void {
    this.detailTop = Math.max(0, this.detailTop + delta)
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private heights(): { list: number; detail: number } {
    const inner = Math.max(4, this.rows() - 3)
    const list = Math.max(1, Math.floor(inner * LIST_SHARE))
    return { list, detail: Math.max(1, inner - list) }
  }

  private listLines(width: number, height: number): string[] {
    const t = this.theme
    if (this.calls.length === 0) {
      return [t.fg("dim", this.errorsOnly ? "no failed calls in this turn" : "no tool calls in this turn")]
    }
    if (this.selected < this.listTop) this.listTop = this.selected
    if (this.selected >= this.listTop + height) this.listTop = this.selected - height + 1
    const nameWidth = Math.min(20, Math.max(...this.calls.map((c) => c.name.length)))
    return this.calls.slice(this.listTop, this.listTop + height).map((call, i) => {
      const at = this.listTop + i
      const mark = call.output === undefined ? "…" : call.isError ? "✗" : "✓"
      const color = call.output === undefined ? "dim" : call.isError ? "error" : "success"
      const name = truncateToWidth(call.name, nameWidth).padEnd(nameWidth)
      const time = duration(call.durationMs)
      const prefix = `${at === this.selected ? "›" : " "} ${mark} ${name}  `
      const room = Math.max(1, width - visibleWidth(prefix) - time.length - 1)
      const text = truncateToWidth(plain(summary(call)), room)
      const gap = " ".repeat(Math.max(1, width - visibleWidth(prefix) - visibleWidth(text) - time.length))
      const line = `${at === this.selected ? "›" : " "} ${t.fg(color, mark)} ${t.bold(name)}  ${text}${gap}${t.fg("dim", time)}`
      return at === this.selected ? t.fg("accent", line) : line
    })
  }

  private detailLines(width: number): string[] {
    const call = this.current()
    if (!call) return []
    const t = this.theme
    const wrap = (text: string) => plain(text).split("\n").flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l, width)))
    const status = call.output === undefined ? "running" : call.isError ? "error" : "ok"
    const lines = [
      t.bold(`${call.name}  ${status}${call.durationMs !== undefined ? `  ${duration(call.durationMs)}` : ""}`),
      "",
      t.fg("dim", "call"),
      ...wrap(commandText(call)),
      "",
      t.fg("dim", "output"),
    ]
    if (call.output === undefined) lines.push(t.fg("dim", "(no result yet)"))
    else if (call.output.trim() === "") lines.push(t.fg("dim", "(empty)"))
    else lines.push(...wrap(call.output.replace(/\n+$/, "")))
    return lines
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(10, width - 4)
    const { list, detail } = this.heights()
    const body = this.detailLines(inner)
    this.detailTop = Math.min(this.detailTop, Math.max(0, body.length - detail))
    const shownDetail = body.slice(this.detailTop, this.detailTop + detail)
    while (shownDetail.length < detail) shownDetail.push("")
    const shownList = this.listLines(inner, list)
    while (shownList.length < list) shownList.push("")

    const p = this.position
    const turn = `${p.latest ? "latest turn" : "turn"} ${p.index + 1}/${p.total}`
    const count = `${this.calls.length}${this.errorsOnly ? ` failed of ${this.all.length}` : ""} call${this.all.length === 1 ? "" : "s"}`
    const more = body.length > detail ? ` · ${this.detailTop + 1}-${Math.min(body.length, this.detailTop + detail)}/${body.length}` : ""
    const title = ` trail browser · ${turn} · ${count}${more} `
    const keys = this.flash || "j/k call · J/K scroll · ←/→ turn · y copy call · Y copy output · e errors · q back"

    const border = (s: string) => t.fg("border", s)
    const row = (s: string) => border("│ ") + truncateToWidth(s, inner) + " ".repeat(Math.max(0, inner - visibleWidth(truncateToWidth(s, inner)))) + border(" │")
    const rule = (label: string, left: string, right: string) => {
      const text = truncateToWidth(label, inner)
      return border(left + "─") + t.fg("accent", text) + border("─".repeat(Math.max(0, inner - visibleWidth(text))) + "─" + right)
    }
    return [
      rule(title, "┌", "┐"),
      ...shownList.map(row),
      rule("", "├", "┤"),
      ...shownDetail.map(row),
      rule(` ${keys} `, "└", "┘"),
    ]
  }
}
