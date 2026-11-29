import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { type Link, type StoreArtifact, taskGraph } from "../task-graph/graph"
import { STATUSES } from "../lib/mutations"
import { faint, readerHeight } from "../turn-reader/reader"
import {
  finished,
  type TaskRow,
  KIND_COLORS,
  PRIORITY_COLORS,
  PRIORITY_ICONS,
  sortTasks,
  STATUS_COLORS,
  TYPE_COLORS,
  whereFrom,
} from "./tasks"

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 2
const KIND_WIDTH = 8
const TYPE_WIDTH = 7
const ACTIVE_MARK = "◆"
const CURRENT_MARK = "✓"

interface ReaderTheme {
  fg(color: any, text: string): string
  bg(color: any, text: string): string
  bold(text: string): string
}

/** The two views of the reader: the task list, and the associations of the highlighted task. */
export type TaskReaderView = "list" | "details"

/**
 * Boxed task list of one context at the turn reader's width, one line per
 * task: priority icon, kind, slug and a right-aligned status, the
 * session's active task marked. The details view lists the highlighted
 * task's parent, children, plans, hand-offs, refs and referrers.
 */
export class TaskReader {
  private selected = 0
  private offset = 0
  private detailOffset = 0
  private linkAt = 0
  private picking: number | undefined
  private flash = ""
  private tasks: TaskRow[]
  private mode: TaskReaderView = "list"

  constructor(
    private theme: ReaderTheme,
    private rows: () => number,
    private context: string,
    tasks: TaskRow[],
    private artifacts: readonly StoreArtifact[],
    private active: string | undefined,
  ) {
    this.tasks = sortTasks(tasks)
    const at = this.tasks.findIndex((t) => t.address === active)
    if (at >= 0) this.selected = at
  }

  /** Replace the data after a store change, keeping the highlighted task. */
  reload(tasks: TaskRow[], artifacts: readonly StoreArtifact[]): void {
    const keep = this.current()?.address
    this.tasks = sortTasks(tasks)
    this.artifacts = artifacts
    const at = this.tasks.findIndex((t) => t.address === keep)
    this.selected = at >= 0 ? at : Math.min(this.selected, Math.max(0, this.tasks.length - 1))
    this.linkAt = Math.min(this.linkAt, Math.max(0, this.links().length - 1))
  }

  /** Whether the status picker is open. */
  isPicking(): boolean {
    return this.picking !== undefined
  }

  /** Open the status picker on the highlighted task's current status. */
  openPicker(): void {
    const task = this.current()
    if (!task) return
    this.picking = Math.max(0, STATUSES.indexOf(task.status as (typeof STATUSES)[number]))
  }

  movePicker(delta: number): void {
    if (this.picking === undefined) return
    this.picking = Math.max(0, Math.min(STATUSES.length - 1, this.picking + delta))
  }

  /** Close the picker; returns the chosen status when `accept`. */
  closePicker(accept: boolean): string | undefined {
    const at = this.picking
    this.picking = undefined
    return accept && at !== undefined ? STATUSES[at] : undefined
  }

  current(): TaskRow | undefined {
    return this.tasks[this.selected]
  }

  view(): TaskReaderView {
    return this.mode
  }

  /** Switch between the task list and the highlighted task's details. */
  toggleView(): void {
    this.mode = this.mode === "list" ? "details" : "list"
    this.detailOffset = 0
    this.linkAt = 0
  }

  /** The highlighted link of the details view. */
  currentLink(): Link | undefined {
    return this.links()[this.linkAt]
  }

  /** Move the details cursor between the links of the highlighted task. */
  moveLink(delta: number): void {
    const n = this.links().length
    this.linkAt = Math.max(0, Math.min(n - 1, this.linkAt + delta))
  }

  setActive(address: string | undefined): void {
    this.active = address
  }

  move(delta: number): void {
    this.selected = Math.max(0, Math.min(this.tasks.length - 1, this.selected + delta))
    this.detailOffset = 0
    this.linkAt = 0
  }

  top(): void {
    this.move(-this.tasks.length)
  }

  bottom(): void {
    this.move(this.tasks.length)
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private taskLine(task: TaskRow, at: number, inner: number, header = false): string {
    const t = this.theme
    const selected = !header && at === this.selected
    const isActive = task.address === this.active
    const caret = PRIORITY_ICONS[task.priority]
    const icon = caret ? t.fg(PRIORITY_COLORS[task.priority]!, caret) : " "
    const kind = task.kind ? t.fg(KIND_COLORS[task.kind] ?? "muted", task.kind.padEnd(KIND_WIDTH)) : t.fg("dim", "-".padEnd(KIND_WIDTH))
    const mark = isActive ? ` ${t.fg("accent", ACTIVE_MARK)}` : ""
    const status = t.fg(STATUS_COLORS[task.status] ?? "muted", task.status)
    const left = `${icon} ${kind} `
    const room = Math.max(1, inner - visibleWidth(left) - visibleWidth(mark) - task.status.length - 1)
    const slug = truncateToWidth(task.name, room, "…")
    const name = selected || isActive || header ? t.bold(slug) : slug
    const gap = " ".repeat(Math.max(1, inner - visibleWidth(left) - visibleWidth(slug) - visibleWidth(mark) - task.status.length))
    const line = `${left}${name}${mark}${gap}${status}`
    if (selected) return t.bg("selectedBg", line)
    return header || (isActive && !finished(task)) ? line : faint(line)
  }

  private graph(task: TaskRow) {
    return taskGraph(this.artifacts.find((a) => a.address === task.address)!, this.artifacts)
  }

  private sections(task: TaskRow): { label: string; links: Link[]; note?: string }[] {
    const g = this.graph(task)
    const out: { label: string; links: Link[]; note?: string }[] = [
      { label: "parent", links: [g.parent], note: g.implicitParent ? "(context, none declared)" : "" },
    ]
    if (g.children.length > 0) out.push({ label: "children", links: g.children })
    if (g.plans.length > 0) out.push({ label: "plans", links: g.plans })
    if (g.handoffs.length > 0) out.push({ label: "hand-offs", links: g.handoffs })
    out.push({ label: "refs", links: g.refs })
    out.push({ label: "referenced by", links: g.referencedBy })
    return out
  }

  private links(): Link[] {
    const task = this.current()
    return task ? this.sections(task).flatMap((s) => s.links) : []
  }

  private linkLine(l: Link, inner: number, selected: boolean): string {
    const t = this.theme
    const type = t.fg(TYPE_COLORS[l.type] ?? "muted", l.type.padEnd(TYPE_WIDTH))
    const where = whereFrom(l.context, this.context)
    const place = where && l.type !== "context" ? t.fg("dim", `  ${where}`) : ""
    const status = l.status ? t.fg(STATUS_COLORS[l.status] ?? "muted", l.status) : ""
    const name = l.known ? l.name : t.fg("error", `${l.name} (missing)`)
    const left = `    ${type} ${name}${place}`
    const cut = truncateToWidth(left, Math.max(1, inner - visibleWidth(status) - 1), "…")
    const line = cut + " ".repeat(Math.max(1, inner - visibleWidth(cut) - visibleWidth(status))) + status
    return selected ? t.bg("selectedBg", line) : line
  }

  private detailLines(task: TaskRow, inner: number): { lines: string[]; cursor: number } {
    const t = this.theme
    const out = [this.taskLine(task, this.selected, inner, true), ""]
    let at = 0
    let cursor = 0
    for (const s of this.sections(task)) {
      out.push(`  ${t.fg("muted", s.label)} ${t.fg("dim", s.note ?? String(s.links.length))}`)
      for (const l of s.links) {
        if (at === this.linkAt) cursor = out.length
        out.push(this.linkLine(l, inner, at === this.linkAt))
        at++
      }
    }
    return { lines: out, cursor }
  }

  private pickerBody(inner: number): { lines: string[]; total: number; from: number } {
    const t = this.theme
    const task = this.current()!
    const lines = [this.taskLine(task, this.selected, inner, true), "", `  ${t.fg("muted", "set status")}`]
    STATUSES.forEach((status, at) => {
      const label = t.fg(STATUS_COLORS[status] ?? "muted", status)
      const mark = status === task.status ? t.fg("dim", ` ${CURRENT_MARK}`) : ""
      const line = `    ${label}${mark}`
      lines.push(at === this.picking ? t.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line)
    })
    return { lines, total: lines.length, from: 0 }
  }

  private listBody(inner: number, viewport: number): { lines: string[]; total: number; from: number } {
    const lines = this.tasks.map((task, at) => this.taskLine(task, at, inner))
    if (this.selected < this.offset) this.offset = this.selected
    if (this.selected >= this.offset + viewport) this.offset = this.selected - viewport + 1
    return { lines: lines.slice(this.offset, this.offset + viewport), total: lines.length, from: this.offset }
  }

  private detailBody(inner: number, viewport: number): { lines: string[]; total: number; from: number } {
    const task = this.current()
    if (!task) return { lines: [], total: 0, from: 0 }
    const { lines, cursor } = this.detailLines(task, inner)
    if (cursor < this.detailOffset) this.detailOffset = cursor
    if (cursor >= this.detailOffset + viewport) this.detailOffset = cursor - viewport + 1
    this.detailOffset = Math.min(this.detailOffset, Math.max(0, lines.length - viewport))
    return { lines: lines.slice(this.detailOffset, this.detailOffset + viewport), total: lines.length, from: this.detailOffset }
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const viewport = Math.max(1, readerHeight(this.rows()) - CHROME_Y)
    const empty = this.tasks.length === 0
    const body = empty
      ? { lines: [t.fg("dim", "no tasks in this context")], total: 1, from: 0 }
      : this.picking !== undefined
        ? this.pickerBody(inner)
        : this.mode === "list"
        ? this.listBody(inner, viewport)
        : this.detailBody(inner, viewport)

    const slug = this.context.split("/")[2] ?? this.context
    const head = this.mode === "list" ? ` tasks · ${slug} ` : ` task · ${slug} · ${this.selected + 1}/${this.tasks.length} `
    const scroll = body.total > viewport ? `${body.from + 1}-${body.from + body.lines.length}/${body.total} · ` : ""
    const keys = this.picking !== undefined
      ? "↑↓ status · enter set · esc cancel"
      : this.mode === "list"
        ? "↑↓ task · e edit · s status · l link · tab details · q close"
        : "↑↓ item · ←→ task · e edit · s status · l link · tab list · q close"
    const foot = ` ${truncateToWidth(this.flash || scroll + keys, Math.max(1, width - 6), "…")} `

    const border = (s: string) => t.fg("borderMuted", s)
    const pad = " ".repeat(PAD_X)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│") + pad + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + pad + border("│")
    }
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...body.lines.map(row), bottom]
  }
}
