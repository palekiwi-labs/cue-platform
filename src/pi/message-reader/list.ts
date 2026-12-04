import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import type { BranchTurn } from "../turn-reader/latest-turn"
import { faint, readerHeight } from "../turn-reader/reader"

/** Wrapped lines of a message shown before it is cut. */
export const MAX_LINES = 6

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 2
const GUTTER = 2

interface ListTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/** One user or agent message of the branch. */
export interface BranchMessage {
  role: "user" | "agent"
  /** One-based position of the message's turn among all turns of the branch. */
  turn: number
  /** Key of the message's turn, as `branchTurns` gives it. */
  key: string
  text: string
}

/** User and agent messages of `turns`, oldest first, skipping empty ones. */
export function branchMessages(turns: readonly BranchTurn[]): BranchMessage[] {
  return turns.flatMap((t, i) => {
    const user: BranchMessage[] = t.prompt !== "" ? [{ role: "user", turn: i + 1, key: t.key, text: t.prompt }] : []
    return [...user, ...t.texts.map((text) => ({ role: "agent" as const, turn: i + 1, key: t.key, text }))]
  })
}

function plain(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, "")
    .replace(/\t/g, "  ")
    .replace(/\r/g, "")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
}

/** `text` wrapped to `width`, blank runs collapsed, cut after `MAX_LINES` lines. */
export function previewLines(text: string, width: number): { lines: string[]; cut: number } {
  const source = plain(text).replace(/\n{3,}/g, "\n\n").trim().split("\n")
  const wrapped = source.flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l, Math.max(1, width))))
  return { lines: wrapped.slice(0, MAX_LINES), cut: Math.max(0, wrapped.length - MAX_LINES) }
}

/**
 * Boxed list of the branch's user and agent messages at the turn reader's
 * width, one block per message, with a cursor on one message. Opens on the
 * latest message.
 */
export class MessageList {
  private selected: number
  private offset = 0
  private flash = ""

  constructor(
    private theme: ListTheme,
    private rows: () => number,
    private messages: BranchMessage[],
  ) {
    this.selected = Math.max(0, messages.length - 1)
    this.offset = Number.MAX_SAFE_INTEGER
  }

  current(): BranchMessage | undefined {
    return this.messages[this.selected]
  }

  move(delta: number): void {
    this.selected = Math.max(0, Math.min(this.messages.length - 1, this.selected + delta))
  }

  top(): void {
    this.selected = 0
  }

  bottom(): void {
    this.selected = Math.max(0, this.messages.length - 1)
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private block(message: BranchMessage, at: number, inner: number): string[] {
    const t = this.theme
    const selected = at === this.selected
    const who = message.role === "user" ? t.fg("accent", "you") : t.fg("success", "agent")
    const head = `${t.bold(who)} ${t.fg("dim", `· turn ${message.turn}`)}`
    const { lines, cut } = previewLines(message.text, inner - GUTTER)
    const more = cut > 0 ? [t.fg("dim", `… ${cut} more line${cut === 1 ? "" : "s"}`)] : []
    const body = [head, ...lines, ...more]
    if (!selected) return body.map((l) => faint(" ".repeat(GUTTER) + l))
    return body.map((l, i) => (i === 0 ? t.fg("accent", "› ") : " ".repeat(GUTTER)) + l)
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(GUTTER + 1, width - CHROME_X)
    const viewport = Math.max(1, readerHeight(this.rows()) - CHROME_Y)
    const body: string[] = []
    let start = 0
    let end = 0
    this.messages.forEach((m, i) => {
      if (i > 0) body.push("")
      if (i === this.selected) start = body.length
      body.push(...this.block(m, i, inner))
      if (i === this.selected) end = body.length
    })
    if (body.length === 0) body.push(t.fg("dim", "no messages in this session"))
    if (end - start > viewport || start < this.offset) this.offset = start
    else if (end > this.offset + viewport) this.offset = end - viewport
    this.offset = Math.max(0, Math.min(this.offset, body.length - viewport))
    const shown = body.slice(this.offset, this.offset + viewport)

    const n = this.messages.length
    const position = n > 0 ? `${this.selected + 1}/${n}` : "0"
    const head = ` messages · ${position} `
    const scroll = body.length > viewport ? `${this.offset + 1}-${this.offset + shown.length}/${body.length} · ` : ""
    const hints = `${scroll}↑↓ message · g/G first/last · enter read turn · q close`
    const foot = ` ${truncateToWidth(this.flash || hints, Math.max(1, width - 6), "…")} `

    const border = (s: string) => t.fg("borderMuted", s)
    const pad = " ".repeat(PAD_X)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│") + pad + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + pad + border("│")
    }
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...shown.map(row), bottom]
  }
}
