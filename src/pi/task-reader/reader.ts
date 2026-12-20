import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { type Link, type StoreArtifact, taskGraph } from "../task-graph/graph"
import type { Target } from "../lib/default-target"
import { type PickedField, PRIORITIES, STATUSES } from "../lib/mutations"
import { readerHeight } from "../turn-reader/reader"
import { taskLine } from "./row"
import { FOLDED_STATUSES, type GroupRow, groupTasks, PRIORITY_COLORS, type TaskRow, STATUS_COLORS, TYPE_COLORS, whereFrom } from "./tasks"

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 2
const TYPE_WIDTH = 7
const CURRENT_MARK = "✓"
const CHOICES: Record<PickedField, readonly string[]> = { status: STATUSES, priority: PRIORITIES }
const CHOICE_COLORS: Record<PickedField, Record<string, string>> = { status: STATUS_COLORS, priority: PRIORITY_COLORS }

interface ReaderTheme {
  fg(color: any, text: string): string
  bg(color: any, text: string): string
  bold(text: string): string
}

/** The two views of the reader: the task list, and the associations of the highlighted task. */
export type TaskReaderView = "list" | "details"

/**
 * Boxed task list of one context at the turn reader's width, grouped
 * under foldable status sections, one line per task: priority icon, slug
 * and a right-aligned kind, the session's active task marked. The details
 * view lists the highlighted task's parent, children, plans, hand-offs,
 * refs and referrers.
 */
export class TaskReader {
  private selected = 0
  private offset = 0
  private detailOffset = 0
  private linkAt = 0
  private picking: number | undefined
  private pickField: PickedField = "status"
  private flash = ""
  private tasks: readonly TaskRow[]
  private folded: Set<string>
  private rows: GroupRow[] = []
  private mode: TaskReaderView = "list"

  constructor(
    private theme: ReaderTheme,
    private height: () => number,
    private context: string,
    tasks: TaskRow[],
    private artifacts: readonly StoreArtifact[],
    private active: string | undefined,
    private target: Target = "here",
  ) {
    this.tasks = tasks
    this.folded = new Set(FOLDED_STATUSES)
    const own = tasks.find((t) => t.address === active)
    if (own) this.folded.delete(own.status)
    this.regroup()
    this.selectKey(active)
    if (this.rows[this.selected]?.kind !== "task") this.selected = Math.max(0, this.rows.findIndex((r) => r.kind === "task"))
  }

  private regroup(): void {
    this.rows = groupTasks(this.tasks, this.folded)
  }

  private selectKey(key: string | undefined): boolean {
    const at = this.rows.findIndex((r) => r.key === key)
    if (at >= 0) this.selected = at
    return at >= 0
  }

  /** Replace the data after a store change, keeping the highlighted task. */
  reload(tasks: TaskRow[], artifacts: readonly StoreArtifact[]): void {
    const keep = this.rows[this.selected]?.key
    this.tasks = tasks
    this.artifacts = artifacts
    const moved = tasks.find((t) => t.address === keep)
    if (moved) this.folded.delete(moved.status)
    this.regroup()
    if (!this.selectKey(keep)) this.selected = Math.min(this.selected, Math.max(0, this.rows.length - 1))
    this.linkAt = Math.min(this.linkAt, Math.max(0, this.links().length - 1))
  }

  /** Where `s` starts a session. */
  sessionTarget(): Target {
    return this.target
  }

  /** Switch the session target between here and tmux. */
  toggleTarget(): void {
    this.target = this.target === "here" ? "tmux" : "here"
  }

  /** Whether a field picker is open. */
  isPicking(): boolean {
    return this.picking !== undefined
  }

  /** The field the open picker sets. */
  pickedField(): PickedField {
    return this.pickField
  }

  /** Open the picker for `field` on the highlighted task's current value. */
  openPicker(field: PickedField = "status"): void {
    const task = this.current()
    if (!task) return
    this.pickField = field
    this.picking = Math.max(0, CHOICES[field].indexOf(task[field]))
  }

  movePicker(delta: number): void {
    if (this.picking === undefined) return
    this.picking = Math.max(0, Math.min(CHOICES[this.pickField].length - 1, this.picking + delta))
  }

  /** Close the picker; returns the chosen value when `accept`. */
  closePicker(accept: boolean): string | undefined {
    const at = this.picking
    this.picking = undefined
    return accept && at !== undefined ? CHOICES[this.pickField][at] : undefined
  }

  /** The highlighted task; undefined on a status section. */
  current(): TaskRow | undefined {
    const r = this.rows[this.selected]
    return r?.kind === "task" ? r.task : undefined
  }

  /** Whether a status section, not a task, is highlighted. */
  onSection(): boolean {
    return this.rows[this.selected]?.kind === "section"
  }

  private setFold(status: string, shut: boolean): void {
    if (shut) this.folded.add(status)
    else this.folded.delete(status)
    this.regroup()
    this.selectKey(`status:${status}`)
  }

  /** Fold or unfold the highlighted section, or the section of the highlighted task. */
  toggleFold(): void {
    const r = this.rows[this.selected]
    if (!r) return
    const status = r.kind === "section" ? r.status : r.task.status
    this.setFold(status, !this.folded.has(status))
  }

  /** left: fold an open section, from a task move to its section. */
  close(): void {
    const r = this.rows[this.selected]
    if (!r) return
    if (r.kind === "task") this.selectKey(`status:${r.task.status}`)
    else if (!r.folded) this.setFold(r.status, true)
  }

  /** right: unfold a folded section. */
  open(): void {
    const r = this.rows[this.selected]
    if (r?.kind === "section" && r.folded) this.setFold(r.status, false)
  }

  /** Fold every section, or unfold them all when all are folded. */
  toggleAll(): void {
    const statuses = this.rows.filter((r) => r.kind === "section").map((r) => (r as { status: string }).status)
    const keep = this.rows[this.selected]
    const shut = statuses.some((s) => !this.folded.has(s))
    for (const s of statuses) shut ? this.folded.add(s) : this.folded.delete(s)
    this.regroup()
    const status = keep?.kind === "task" ? keep.task.status : keep?.status
    if (!keep || !this.selectKey(keep.key)) this.selectKey(`status:${status}`)
  }

  view(): TaskReaderView {
    return this.mode
  }

  /** Switch between the task list and the highlighted task's details. */
  toggleView(): void {
    if (this.mode === "list" && !this.current()) return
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

  /** Move the list cursor over sections and tasks. */
  move(delta: number): void {
    this.selected = Math.max(0, Math.min(this.rows.length - 1, this.selected + delta))
    this.detailOffset = 0
    this.linkAt = 0
  }

  /** Step to the next or previous shown task, skipping sections. */
  moveTask(delta: number): void {
    const shown = this.shownTasks()
    const at = shown.indexOf(this.selected)
    const next = shown[Math.max(0, Math.min(shown.length - 1, at + delta))]
    if (next === undefined) return
    this.selected = next
    this.detailOffset = 0
    this.linkAt = 0
  }

  private shownTasks(): number[] {
    return this.rows.flatMap((r, at) => (r.kind === "task" ? [at] : []))
  }

  top(): void {
    this.move(-this.rows.length)
  }

  bottom(): void {
    this.move(this.rows.length)
  }

  showFlash(text: string): void {
    this.flash = text
  }

  clearFlash(): void {
    this.flash = ""
  }

  invalidate(): void {}

  private taskLine(task: TaskRow, at: number, inner: number, header = false): string {
    const selected = !header && at === this.selected
    const isActive = task.address === this.active
    const indent = header ? "" : "  "
    const line = indent + taskLine(this.theme, task, inner - indent.length, { strong: selected || isActive || header, active: isActive, status: header })
    return selected ? this.theme.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line
  }

  private sectionLine(r: Extract<GroupRow, { kind: "section" }>, at: number, inner: number): string {
    const t = this.theme
    const line = `${t.fg("dim", r.folded ? "▸ " : "▾ ")}${t.fg(STATUS_COLORS[r.status] ?? "muted", t.bold(r.status))} ${t.fg("dim", String(r.count))}`
    return at === this.selected ? t.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line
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
    const lines = [this.taskLine(task, this.selected, inner, true), "", `  ${t.fg("muted", `set ${this.pickField}`)}`]
    const field = this.pickField
    CHOICES[field].forEach((value, at) => {
      const label = t.fg(CHOICE_COLORS[field][value] ?? "muted", value)
      const mark = value === task[field] ? t.fg("dim", ` ${CURRENT_MARK}`) : ""
      const line = `    ${label}${mark}`
      lines.push(at === this.picking ? t.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line)
    })
    return { lines, total: lines.length, from: 0 }
  }

  private listBody(inner: number, viewport: number): { lines: string[]; total: number; from: number } {
    const lines = this.rows.map((r, at) => (r.kind === "task" ? this.taskLine(r.task, at, inner) : this.sectionLine(r, at, inner)))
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
    const viewport = Math.max(1, readerHeight(this.height()) - CHROME_Y)
    const empty = this.tasks.length === 0
    const body = empty
      ? { lines: [t.fg("dim", "no tasks in this context")], total: 1, from: 0 }
      : this.picking !== undefined
        ? this.pickerBody(inner)
        : this.mode === "list"
        ? this.listBody(inner, viewport)
        : this.detailBody(inner, viewport)

    const slug = this.context.split("/")[2] ?? this.context
    const shown = this.shownTasks()
    const head = this.mode === "list" ? ` tasks · ${slug} ` : ` task · ${slug} · ${shown.indexOf(this.selected) + 1}/${shown.length} `
    const scroll = body.total > viewport ? `${body.from + 1}-${body.from + body.lines.length}/${body.total} · ` : ""
    const keys = this.picking !== undefined
      ? `↑↓ ${this.pickField} · enter set · esc cancel`
      : this.mode === "list"
        ? "↑↓ move · ←→ fold · z all · e edit · S status · P priority · s session · ^t here/tmux · l link · y copy · tab details · q close"
        : "↑↓ item · ←→ task · e edit · S status · P priority · s session · ^t here/tmux · l link · y copy · tab list · q close"
    const foot = ` ${truncateToWidth(this.flash || scroll + keys, Math.max(1, width - 6), "…")} `

    const border = (s: string) => t.fg("borderMuted", s)
    const pad = " ".repeat(PAD_X)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│") + pad + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + pad + border("│")
    }
    const badge = t.fg(this.target === "here" ? "warning" : "muted", `[${this.target}]`) + " "
    const top = border("╭─") + t.fg("accent", t.bold(head)) + badge + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head) - visibleWidth(badge))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...body.lines.map(row), bottom]
  }
}
