/**
 * The context list shared by the cue browser and the PR review picker:
 * which rows show for a query and recency window, and how a row reads.
 */

import type { Theme } from "../prs/ui"
import { fuzzyFilter, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { collapseTree, type ContextRow, filterRecent, relativeAge, sortFlatContexts, treePrefix } from "./model"
import type { TaskCounts } from "../lib/task-counts"

const pad = (s: string, w: number): string => truncateToWidth(s, w, "…", true)

/**
 * Pad or cut to `w` columns. Unlike truncateToWidth it emits no ANSI
 * reset when cutting, so a row's selection background survives.
 */
export const clip = (s: string, w: number): string => {
  if (w <= 0) return ""
  const sw = visibleWidth(s)
  if (sw <= w) return s + " ".repeat(w - sw)
  return sliceByColumn(s, 0, w - 1, true) + "…"
}

/** Widest slug column a row of `width` gets: 40, or 45% of wide rows. */
const slugCap = (width: number): number => Math.max(40, Math.floor(width * 0.45))

/** The tree before folding: recent contexts (with ancestors), or all. */
export function treeRows(rows: ContextRow[], recent: boolean, now: number, days: number): ContextRow[] {
  return recent ? filterRecent(rows, now, days) : rows
}

/**
 * Rows to show: the folded tree, or with a query, fuzzy matches over the
 * same set — folded, old or not only when the recency window is off.
 * Ancestor-only scaffolding is dropped before matching; flat lists sort
 * by recency.
 */
export function shownContexts(
  rows: ContextRow[],
  query: string,
  tree: ContextRow[],
  collapsed: ReadonlySet<string>,
  flat = false,
): ContextRow[] {
  const candidates = tree.filter((r) => !r.ancestorOnly)
  if (query.trim() === "") {
    return flat
      ? sortFlatContexts(candidates)
      : collapseTree(tree, collapsed).rows
  }
  return fuzzyFilter(candidates, query, (r) => `${r.slug} ${r.title} ${r.scope}`)
}

/** Slug column width fitting `rows`, never below `min`; contextLine caps it to the row width. */
export function slugWidthFor(rows: ContextRow[], collapsed: ReadonlySet<string>, min: number): number {
  const widths = rows.map((r) =>
    visibleWidth(treePrefix(r) + r.slug) + (collapsed.has(r.address) ? 5 : 0))
  return Math.max(min, ...widths)
}

export interface ContextLineOpts {
  /** Draw tree connectors (no query). */
  tree: boolean
  /** The session's context, highlighted. */
  here: string | undefined
  /** Slug colours by address (e.g. a branch link), after `here`. */
  tones?: ReadonlyMap<string, Parameters<Theme["fg"]>[0]>
  /** Rows span several scopes: show the scope in place of the title. */
  mixed: boolean
  /** Folded rows and how many descendants they hide. */
  hidden: ReadonlyMap<string, number>
  slugWidth: number
  now: number
  width: number
  /** Outstanding tasks per address and their column layout; no column when absent. */
  tasks?: { counts: ReadonlyMap<string, TaskCounts>; layout: TaskColumns }
}

/** Widths of the wip and open sub-columns; 0 hides one. */
export interface TaskColumns {
  wip: number
  open: number
}

const wipText = (c: TaskCounts | undefined) => (c && c.wip > 0 ? `${c.wip}w` : "")
const openText = (c: TaskCounts | undefined) => (c && c.open > 0 ? `${c.open}o` : "")

/** Sub-column widths fitting every count in `counts`. */
export function taskColumns(counts: Iterable<TaskCounts>): TaskColumns {
  let wip = 0
  let open = 0
  for (const c of counts) {
    wip = Math.max(wip, wipText(c).length)
    open = Math.max(open, openText(c).length)
  }
  return { wip, open }
}

/**
 * Task column: urgency mark (`!` for high or critical), then wip and
 * open counts right-aligned in their sub-columns; blank when none.
 */
export function taskCell(t: Theme, c: TaskCounts | undefined, l: TaskColumns): string {
  if (l.wip === 0 && l.open === 0) return ""
  const mark = c && c.urgent > 0 ? t.fg("error", "!") : " "
  const sub = (text: string, w: number, tone: Parameters<Theme["fg"]>[0]) =>
    w === 0 ? "" : " " + " ".repeat(w - text.length) + (text ? t.fg(tone, text) : "")
  return ` ${mark}${sub(wipText(c), l.wip, "accent")}${sub(openText(c), l.open, "muted")}`
}

/** One context row: pin, tree and slug, age, title. */
export function contextLine(t: Theme, r: ContextRow, o: ContextLineOpts): string {
  const pin = r.pinned ? t.fg("warning", "*") : " "
  // Cut the plain slug before styling: cutting styled text would reset
  // the selection background for the rest of the row.
  const slugW = Math.min(o.slugWidth, slugCap(o.width))
  const prefix = o.tree ? treePrefix(r) : ""
  const marker = o.hidden.has(r.address) ? ` +${o.hidden.get(r.address)}` : ""
  const room = slugW - visibleWidth(prefix) - visibleWidth(marker)
  const slug = visibleWidth(r.slug) > room ? clip(r.slug, room) : r.slug
  const tone = o.tones?.get(r.address)
  const styled = r.address === o.here ? t.fg("accent", slug) : tone ? t.fg(tone, slug) : r.ancestorOnly || r.archivedAt !== null ? t.fg("dim", slug) : slug
  const name = clip(t.fg("dim", prefix) + styled + t.fg("dim", marker), slugW)
  const archived = r.archivedAt !== null ? `${t.fg("dim", "ARCHIVED")} ` : ""
  const age = t.fg("muted", relativeAge(r.lastLoggedAt, o.now).padStart(4))
  // Cross-repo lists show the scope in place of the title, as cue.nvim does.
  const rest = o.mixed ? t.fg("muted", r.scope) : t.fg("muted", r.title)
  const tasks = o.tasks ? taskCell(t, o.tasks.counts.get(r.address), o.tasks.layout) : ""
  return clip(`${pin} ${name} ${age}${tasks} ${archived}${rest}`, o.width)
}
