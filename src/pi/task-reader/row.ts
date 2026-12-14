import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { STATUSES } from "../lib/mutations"
import { KIND_COLORS, PRIORITY_COLORS, PRIORITY_ICONS, STATUS_COLORS, type TaskRow } from "./tasks"

const STATUS_WIDTH = Math.max(...STATUSES.map((status) => status.length))
const ACTIVE_MARK = "◆"

interface RowTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/**
 * One task as a line of `width` columns: priority icon, padded status,
 * slug, the active-task mark and `tag`, and the kind right-aligned.
 * `style` decorates the slug and `strong` bolds it; `status: false` leaves the status out. The caller adds any selection background.
 */
export function taskLine(
  t: RowTheme,
  task: TaskRow,
  width: number,
  opts: { strong: boolean; active: boolean; status?: boolean; tag?: string; style?: (slug: string) => string },
): string {
  const caret = PRIORITY_ICONS[task.priority]
  const icon = caret ? t.fg(PRIORITY_COLORS[task.priority]!, caret) : " "
  const status = t.fg(STATUS_COLORS[task.status] ?? "muted", task.status.padEnd(STATUS_WIDTH))
  const mark = (opts.active ? ` ${t.fg("accent", ACTIVE_MARK)}` : "") + (opts.tag ?? "")
  const kind = task.kind ? t.fg(KIND_COLORS[task.kind] ?? "muted", task.kind) : t.fg("dim", "-")
  const left = opts.status === false ? `${icon} ` : `${icon} ${status} `
  const room = Math.max(1, width - visibleWidth(left) - visibleWidth(mark) - visibleWidth(kind) - 1)
  const slug = truncateToWidth(task.name, room, "…")
  const styled = opts.style ? opts.style(slug) : slug
  const name = opts.strong ? t.bold(styled) : styled
  const gap = " ".repeat(Math.max(1, width - visibleWidth(left) - visibleWidth(slug) - visibleWidth(mark) - visibleWidth(kind)))
  return `${left}${name}${mark}${gap}${kind}`
}
