import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import type { BranchTurn } from "../turn-reader/latest-turn"
import { faint, readerHeight } from "../turn-reader/reader"

/** Wrapped lines of a message shown before it is cut. */
export const MAX_LINES = 6

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 2

/** List key that toggles between each turn's last agent message and all of them. */
export const ALL_KEY = "a"
/** List key that toggles listing only the user messages. */
export const USER_KEY = "u"
/** List key that scrolls the selected message to the top of the view. */
export const TOP_KEY = "t"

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
  /** Whether this is the last agent message of its turn. */
  last?: boolean
}

/** User and agent messages of `turns`, oldest first, skipping empty ones. */
export function branchMessages(turns: readonly BranchTurn[]): BranchMessage[] {
  return turns.flatMap((t, i) => {
    const user: BranchMessage[] = t.prompt !== "" ? [{ role: "user", turn: i + 1, key: t.key, text: t.prompt }] : []
    const agent = t.texts.map((text, at) => ({
      role: "agent" as const, turn: i + 1, key: t.key, text, last: at === t.texts.length - 1,
    }))
    return [...user, ...agent]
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
 * width, one block per message, with the selected message highlighted.
 * Shows each turn's last agent message unless all are toggled on, or only
 * the user messages. Opens on the latest message.
 */
export class MessageList {
  private messages: BranchMessage[] = []
  private selected = 0
  private offset = Number.MAX_SAFE_INTEGER
  private flash = ""
  private allAgent = false
  private userOnly = false
  private pinTop = false
  private pin = 0

  constructor(
    private theme: ListTheme,
    private rows: () => number,
    private all: BranchMessage[],
  ) {
    this.messages = this.visible()
    this.bottom()
  }

  private visible(): BranchMessage[] {
    return this.all.filter((m) => m.role === "user" || (!this.userOnly && (this.allAgent || m.last)))
  }

  private refilter(): void {
    const current = this.current()
    const from = current ? this.all.indexOf(current) : -1
    this.messages = this.visible()
    let at = -1
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.all.indexOf(this.messages[i]!) <= from) {
        at = i
        break
      }
    }
    this.selected = Math.max(0, at)
  }

  /** Toggle between each turn's last agent message and all agent messages. */
  toggleAll(): void {
    this.allAgent = !this.allAgent
    this.userOnly = false
    this.refilter()
  }

  /** Toggle listing only the user messages. */
  toggleUser(): void {
    this.userOnly = !this.userOnly
    this.refilter()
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

  /** Scroll the selected message to the top of the view. */
  toTop(): void {
    this.pinTop = true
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
    const who = message.role === "user" ? t.fg("accent", "you") : t.fg("success", "agent")
    const head = `${t.bold(who)} ${t.fg("dim", `· turn ${message.turn}`)}`
    const { lines, cut } = previewLines(message.text, inner)
    const more = cut > 0 ? [t.fg("dim", `… ${cut} more line${cut === 1 ? "" : "s"}`)] : []
    const body = [head, ...lines, ...more]
    return at === this.selected ? body : body.map(faint)
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const viewport = Math.max(1, readerHeight(this.rows()) - CHROME_Y)
    const body: string[] = []
    let start = 0
    let end = 0
    this.messages.forEach((m, i) => {
      if (i > 0) body.push(m.turn !== this.messages[i - 1]!.turn ? t.fg("borderMuted", "─".repeat(inner)) : "")
      if (i === this.selected) start = body.length
      body.push(...this.block(m, i, inner))
      if (i === this.selected) end = body.length
    })
    if (body.length === 0) body.push(t.fg("dim", "no messages in this session"))
    const endOffset = Math.max(0, body.length - viewport)
    if (this.pinTop) this.pin = this.offset = start
    else if (end - start > viewport || start < this.offset) this.offset = start
    else if (end > this.offset + viewport) this.offset = end - viewport
    this.pinTop = false
    this.offset = Math.max(0, Math.min(this.offset, Math.max(endOffset, this.pin)))
    if (this.offset <= endOffset) this.pin = 0
    const height = this.pin > 0 ? viewport : Math.min(body.length, viewport)
    const shown = body.slice(this.offset, this.offset + height)
    while (shown.length < height) shown.push("")

    const n = this.messages.length
    const position = n > 0 ? `${this.selected + 1}/${n}` : "0"
    const shownKind = this.userOnly ? "your messages" : this.allAgent ? "all messages" : "messages"
    const head = ` ${shownKind} · ${position} `
    const scroll = body.length > viewport || this.offset > 0
      ? `${this.offset + 1}-${Math.min(body.length, this.offset + height)}/${body.length} · `
      : ""
    const hints = `${scroll}↑↓ message · ${TOP_KEY} top · ${ALL_KEY} ${this.allAgent ? "last" : "all"} · ${USER_KEY} ${this.userOnly ? "both" : "you"} · enter read · q close`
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
