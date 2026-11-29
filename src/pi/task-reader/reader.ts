import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { faint, readerHeight } from "../turn-reader/reader"
import {
  active,
  type GlanceTask,
  KIND_COLORS,
  PRIORITY_COLORS,
  REF_COLORS,
  sortTasks,
  splitRef,
  STATUS_COLORS,
  statusCounts,
} from "./tasks"

const PAD_X = 2
const CHROME_X = 2 + 2 * PAD_X
const CHROME_Y = 4
const STATUS_WIDTH = 11
const PRIORITY_WIDTH = 8
const KIND_WIDTH = 8
const REF_TYPE_WIDTH = 7

interface GlanceTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/** Which tasks show their refs underneath. */
export type RefsMode = "none" | "selected" | "all"

const REFS_CYCLE: RefsMode[] = ["selected", "all", "none"]

interface Row {
  task: number
  text: string
}

/**
 * Boxed list of a context's tasks at the turn reader's width: a line of
 * counts per status, then one line per task with its status, priority
 * and kind in fixed columns. Refs show as an indented tree under the
 * selected task, under every task, or not at all.
 */
export class TaskGlance {
  private selected = 0
  private offset = 0
  private flash = ""
  private tasks: GlanceTask[] = []
  private refs: RefsMode = "selected"
  private doneHidden = false

  constructor(
    private theme: GlanceTheme,
    private rows: () => number,
    private context: string,
    private all: GlanceTask[],
  ) {
    this.setTasks()
  }

  private setTasks(): void {
    const sorted = sortTasks(this.all)
    this.tasks = this.doneHidden ? sorted.filter(active) : sorted
    this.selected = Math.min(this.selected, Math.max(0, this.tasks.length - 1))
  }

  current(): GlanceTask | undefined {
    return this.tasks[this.selected]
  }

  move(delta: number): void {
    this.selected = Math.max(0, Math.min(this.tasks.length - 1, this.selected + delta))
  }

  top(): void {
    this.selected = 0
  }

  bottom(): void {
    this.selected = Math.max(0, this.tasks.length - 1)
  }

  /** Step through showing refs under the selected task, under all tasks, and nowhere. */
  cycleRefs(): RefsMode {
    this.refs = REFS_CYCLE[(REFS_CYCLE.indexOf(this.refs) + 1) % REFS_CYCLE.length]!
    return this.refs
  }

  /** Toggle hiding complete and closed tasks, keeping the highlighted task when it stays listed. */
  toggleDone(): void {
    const task = this.current()
    this.doneHidden = !this.doneHidden
    this.setTasks()
    const at = task ? this.tasks.indexOf(task) : -1
    this.selected = at >= 0 ? at : 0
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
    const parts = statusCounts(this.all).map(([status, n]) => `${t.fg(STATUS_COLORS[status] ?? "muted", status)} ${n}`)
    return parts.join(t.fg("dim", " · "))
  }

  private taskLine(task: GlanceTask, at: number, inner: number, nameWidth: number): string {
    const t = this.theme
    const selected = at === this.selected
    const status = t.fg(STATUS_COLORS[task.status] ?? "muted", task.status.padEnd(STATUS_WIDTH))
    const priority = t.fg(PRIORITY_COLORS[task.priority] ?? "muted", task.priority.padEnd(PRIORITY_WIDTH))
    const kind = task.kind ? t.fg(KIND_COLORS[task.kind] ?? "muted", task.kind.padEnd(KIND_WIDTH)) : t.fg("dim", "-".padEnd(KIND_WIDTH))
    const name = task.name.padEnd(nameWidth)
    const fixed = 2 + STATUS_WIDTH + PRIORITY_WIDTH + KIND_WIDTH + nameWidth + 4
    const title = truncateToWidth(task.title, Math.max(1, inner - fixed), "…")
    const gutter = selected ? t.fg("accent", "› ") : "  "
    const line = `${gutter}${status} ${priority} ${kind} ${selected ? t.bold(name) : name} ${t.fg("dim", title)}`
    return selected ? line : faint(line)
  }

  private refLines(task: GlanceTask, at: number): string[] {
    const t = this.theme
    const dim = at !== this.selected
    const indent = " ".repeat(2 + STATUS_WIDTH + 1)
    return task.refs.map((ref, i) => {
      const r = splitRef(ref, this.context)
      const branch = t.fg("borderMuted", i === task.refs.length - 1 ? "└ " : "├ ")
      const type = t.fg(REF_COLORS[r.type] ?? "muted", r.type.padEnd(REF_TYPE_WIDTH))
      const where = r.elsewhere ? t.fg("dim", `  ${r.elsewhere}`) : ""
      const line = `${indent}${branch}${type} ${r.name}${where}`
      return dim ? faint(line) : line
    })
  }

  private showsRefs(at: number): boolean {
    return this.refs === "all" || (this.refs === "selected" && at === this.selected)
  }

  private body(inner: number): Row[] {
    const nameWidth = Math.min(24, Math.max(4, ...this.tasks.map((t) => t.name.length)))
    const rows: Row[] = []
    this.tasks.forEach((task, at) => {
      rows.push({ task: at, text: this.taskLine(task, at, inner, nameWidth) })
      if (!this.showsRefs(at)) return
      if (task.refs.length === 0 && this.refs === "selected") {
        rows.push({ task: at, text: `${" ".repeat(2 + STATUS_WIDTH + 1)}${this.theme.fg("dim", "no refs")}` })
      }
      for (const text of this.refLines(task, at)) rows.push({ task: at, text })
    })
    return rows
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const viewport = Math.max(1, readerHeight(this.rows()) - CHROME_Y)
    const rows = this.tasks.length > 0 ? this.body(inner) : [{ task: 0, text: t.fg("dim", "no open tasks") }]
    const first = rows.findIndex((r) => r.task === this.selected)
    let last = first
    while (last + 1 < rows.length && rows[last + 1]!.task === this.selected) last++
    if (last >= this.offset + viewport) this.offset = Math.max(0, last - viewport + 1)
    if (first < this.offset) this.offset = Math.max(0, first)
    this.offset = Math.min(this.offset, Math.max(0, rows.length - viewport))
    const shown = rows.slice(this.offset, this.offset + viewport).map((r) => r.text)

    const slug = this.context.split("/")[2] ?? this.context
    const n = this.all.length
    const count = this.doneHidden ? `${this.tasks.length} active of ${n}` : `${n}`
    const head = ` tasks · ${slug} · ${count} task${n === 1 ? "" : "s"} `
    const scroll = rows.length > viewport ? `${this.offset + 1}-${this.offset + shown.length}/${rows.length} · ` : ""
    const hints = `${scroll}↑↓ task · r refs: ${this.refs} · d done · q close`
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
