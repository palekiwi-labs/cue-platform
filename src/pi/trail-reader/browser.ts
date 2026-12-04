import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import { highlightCode } from "@earendil-works/pi-coding-agent"
import { commandText, groupCounts, GROUP_COLORS, summary, toolColor, toolGroup, type TrailCall } from "./calls"

/** Share of the inner height the call list takes. */
export const LIST_SHARE = 0.35

export const COPY_COMMAND_KEY = "y"
export const COPY_OUTPUT_KEY = "Y"
export const ERRORS_KEY = "e"
export const PREV_TURN_KEY = "left"
export const NEXT_TURN_KEY = "right"

interface ReaderTheme {
  fg(color: any, text: string): string
  bg(color: any, text: string): string
  bold(text: string): string
}

/** Highlights `code` in `lang`, one string per line. */
export type Highlighter = (code: string, lang: string) => string[]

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

/**
 * Full-screen view of the tool calls of one turn: a call list above the
 * selected call's detail, laid out like the agent monitor.
 */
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
    private highlight: Highlighter = highlightCode,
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

  /** Scroll the detail pane by half its height in `direction`. */
  pageDetail(direction: 1 | -1): void {
    this.scrollDetail(direction * Math.max(1, Math.floor(this.heights().detail / 2)))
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
    const body = Math.max(4, this.rows() - 4)
    const list = Math.max(1, Math.floor(body * LIST_SHARE))
    return { list, detail: Math.max(1, body - list - 1) }
  }

  private listLines(width: number, height: number): string[] {
    const t = this.theme
    if (this.calls.length === 0) {
      return [t.fg("dim", this.errorsOnly ? "no failed calls in this turn" : "no tool calls in this turn")]
    }
    if (this.selected < this.listTop) this.listTop = this.selected
    if (this.selected >= this.listTop + height) this.listTop = this.selected - height + 1
    const nameWidth = Math.min(20, Math.max(4, ...this.calls.map((c) => c.name.length)))
    return this.calls.slice(this.listTop, this.listTop + height).map((call, i) => {
      const selected = this.listTop + i === this.selected
      const name = truncateToWidth(call.name, nameWidth).padEnd(nameWidth)
      const time = duration(call.durationMs)
      const room = Math.max(1, width - nameWidth - 3 - time.length - 1)
      const text = truncateToWidth(plain(summary(call)), room, "…")
      const gap = " ".repeat(Math.max(1, width - nameWidth - 3 - visibleWidth(text) - time.length))
      const styled = call.isError ? t.fg("error", text) : call.output === undefined ? t.fg("dim", text) : text
      const line = ` ${t.fg(toolColor(call), name)}  ${styled}${gap}${t.fg("dim", time)}`
      return selected ? t.bg("selectedBg", t.bold(line)) : line
    })
  }

  private callLines(call: TrailCall): string[] {
    const text = plain(commandText(call))
    if (call.name === "bash") return this.highlight(text, "bash")
    if (toolGroup(call) === "other" && text === JSON.stringify(call.args, null, 2)) return this.highlight(text, "json")
    return text.split("\n")
  }

  private detailLines(width: number): string[] {
    const call = this.current()
    if (!call) return []
    const t = this.theme
    const wrap = (lines: string[]) => lines.flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l, width)))
    const status = call.output === undefined
      ? t.fg("dim", "running")
      : call.isError ? t.fg("error", "failed") : t.fg("muted", "ok")
    const time = call.durationMs !== undefined ? t.fg("dim", `  ${duration(call.durationMs)}`) : ""
    const lines = [
      `${t.bold(t.fg(toolColor(call), call.name))}  ${status}${time}`,
      "",
      t.fg("muted", "call"),
      ...wrap(this.callLines(call)),
      "",
      t.fg("muted", "output"),
    ]
    if (call.output === undefined) lines.push(t.fg("dim", "(no result yet)"))
    else if (call.output.trim() === "") lines.push(t.fg("dim", "(empty)"))
    else {
      const out = wrap(plain(call.output.replace(/\n+$/, "")).split("\n"))
      lines.push(...(call.isError ? out.map((l) => t.fg("error", l)) : out))
    }
    return lines
  }

  private statsLine(): string {
    const t = this.theme
    const failed = this.all.filter((c) => c.isError).length
    const parts = groupCounts(this.all).map(([group, n]) => `${t.fg(GROUP_COLORS[group]!, group)} ${n}`)
    const fail = failed > 0 ? `${t.fg("dim", " · ")}${t.fg("error", `failed ${failed}`)}` : ""
    return parts.join(t.fg("dim", " · ")) + fail
  }

  render(width: number): string[] {
    const t = this.theme
    const height = Math.max(8, this.rows())
    const { list, detail } = this.heights()
    const body = this.detailLines(width)
    this.detailTop = Math.min(this.detailTop, Math.max(0, body.length - detail))
    const shownDetail = body.slice(this.detailTop, this.detailTop + detail)
    const shownList = this.listLines(width, list)
    while (shownList.length < list) shownList.push("")

    const p = this.position
    const turn = `${p.latest ? "latest turn" : "turn"} ${p.index + 1}/${p.total}`
    const n = this.all.length
    const count = `${this.errorsOnly ? `${this.calls.length} failed of ${n}` : n} call${n === 1 ? "" : "s"}`
    const head = `${t.fg("accent", t.bold("trail browser"))}  ${t.bold(turn)}  ${t.fg("muted", count)}  ${this.statsLine()}`
    const keys = ["j/k call", "shift+↑↓ J/K scroll", "←/→ turn", "y copy call", "Y copy output", `e ${this.errorsOnly ? "all" : "errors"}`, "q back"]
    const more = body.length > detail ? `output ${this.detailTop + 1}-${Math.min(body.length, this.detailTop + detail)}/${body.length}` : ""
    const rule = t.fg("border", "-".repeat(width))
    const lines = [head, t.fg("dim", keys.join(" | ")), rule, ...shownList, rule, ...shownDetail]
    while (lines.length < height - 1) lines.push("")
    lines.length = height - 1
    lines.push(this.flash ? t.fg("warning", this.flash) : t.fg("muted", more))
    return lines.map((l) => truncateToWidth(l ?? "", width))
  }
}
