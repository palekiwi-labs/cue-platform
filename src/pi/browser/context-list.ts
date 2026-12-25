/**
 * The context list shared by the cue browser and the PR review picker:
 * which rows show for a query and recency window, and how a row reads.
 */

import { fuzzyFilter, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { collapseTree, type ContextRow, filterProjects, filterRecent, isProject, recency, relativeAge, sortFlatContexts, treePrefix } from "./model"
import type { TaskCounts } from "../lib/task-counts"

interface Theme {
  fg(color: string, text: string): string
  bg(color: string, text: string): string
  bold(text: string): string
}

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

/**
 * The tree before folding: projects only (with ancestors, regardless of
 * recency), recent contexts (with ancestors), or all.
 */
export function treeRows(rows: ContextRow[], recent: boolean, now: number, days: number, projects = false): ContextRow[] {
  if (projects) return filterProjects(rows)
  return recent ? filterRecent(rows, now, days) : rows
}

/** Projects render in bright blue, the terminal's own palette colour. */
export const projectTone = (s: string): string => `\x1b[94m${s}\x1b[39m`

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
    visibleWidth(treePrefix(r) + r.slug) + (collapsed.has(r.address) ? 5 : 0) + (isProject(r) ? 2 : 0))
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
  /** Task counts per address: a task bar and temperature-coloured slugs when given. */
  tasks?: ReadonlyMap<string, TaskCounts>
}

type Tone = Parameters<Theme["fg"]>[0]

/** Bar glyphs: done, in progress, waiting. */
export const BAR_DONE = "■"
export const BAR_WIP = "▩"
export const BAR_WAITING = "□"

export type BarCell = "done" | "wip" | "waiting"

/**
 * One cell per task up to three, filled from the left: done, then in
 * progress, then waiting. Every state present gets a cell; with three
 * tasks or more the spare one shows `■■▩` when the last work is in
 * progress and `■■□` when one waiting task is left after done work.
 */
export function taskBar(c: TaskCounts): BarCell[] {
  if (c.done + c.wip + c.open < 3) {
    const out: BarCell[] = []
    for (const [state, n] of [["done", c.done], ["wip", c.wip], ["waiting", c.open]] as const) {
      for (let i = 0; i < n; i++) out.push(state)
    }
    return out
  }
  const d = c.done > 0
  const w = c.wip > 0
  const o = c.open > 0
  if (d && w && o) return ["done", "wip", "waiting"]
  if (d && w) return ["done", "done", "wip"]
  if (d && o) return c.open === 1 ? ["done", "done", "waiting"] : ["done", "waiting", "waiting"]
  if (d) return ["done", "done", "done"]
  if (w && o) return ["wip", "waiting", "waiting"]
  if (w) return ["wip", "wip", "wip"]
  return ["waiting", "waiting", "waiting"]
}

/** Task bar of a row; blank cells when the context holds no task. */
export function taskCell(t: Theme, c: TaskCounts | undefined): string {
  if (!c) return "    "
  const cells = taskBar(c)
  const draw: Record<BarCell, string> = {
    done: t.fg("success", BAR_DONE),
    wip: `\x1b[2m${t.fg("success", BAR_WIP)}\x1b[22m`,
    waiting: t.fg("dim", BAR_WAITING),
  }
  return " " + cells.map((cell) => draw[cell]).join("") + " ".repeat(3 - cells.length)
}

export type Temperature = "hot" | "warm" | "neutral" | "cool"

/**
 * Basic context temperature: highest outstanding priority (critical 3,
 * high 2, other 1, none 0) plus recency (2 within a day, 1 within a
 * week).
 */
export function temperature(c: TaskCounts | undefined, lastActive: number | null, now: number): Temperature {
  const age = lastActive === null ? Infinity : now - lastActive
  const score = (c?.top ?? 0) + (age < 86400 ? 2 : age < 7 * 86400 ? 1 : 0)
  return score >= 4 ? "hot" : score === 3 ? "warm" : score >= 1 ? "neutral" : "cool"
}

const TEMPERATURE_TONES: Record<Temperature, Tone | undefined> = {
  hot: "error",
  warm: "warning",
  neutral: undefined,
  cool: "muted",
}

/**
 * One context row: pin, tree and slug, age, title. With task counts the
 * task bar and age lead the row instead, so they hold a fixed column.
 */
export function contextLine(t: Theme, r: ContextRow, o: ContextLineOpts): string {
  const pin = r.pinned ? t.fg("warning", "*") : " "
  const hereMark = r.address === o.here ? t.fg("accent", "▸") : " "
  // Cut the plain slug before styling: cutting styled text would reset
  // the selection background for the rest of the row.
  const slugW = Math.min(o.slugWidth, slugCap(o.width))
  const prefix = o.tree ? treePrefix(r) : ""
  const marker = o.hidden.has(r.address) ? ` +${o.hidden.get(r.address)}` : ""
  const project = isProject(r)
  const room = slugW - visibleWidth(prefix) - visibleWidth(marker) - (project ? 2 : 0)
  const cut = visibleWidth(r.slug) > room ? clip(r.slug, room) : r.slug
  const slug = project ? `[${cut}]` : cut
  const tone = o.tones?.get(r.address)
  const heat = o.tasks ? TEMPERATURE_TONES[temperature(o.tasks.get(r.address), recency(r), o.now)] : undefined
  const styled = r.ancestorOnly || r.archivedAt !== null
    ? t.fg("dim", slug)
    : project ? projectTone(slug)
    : tone ? t.fg(tone, slug)
    : o.tasks ? (heat ? t.fg(heat, slug) : slug)
    : r.address === o.here ? t.fg("accent", slug) : slug
  const name = clip(t.fg("dim", prefix) + styled + t.fg("dim", marker), slugW)
  const archived = r.archivedAt !== null ? `${t.fg("dim", "ARCHIVED")} ` : ""
  const age = t.fg("muted", relativeAge(r.lastLoggedAt, o.now).padStart(4))
  // Cross-repo lists show the scope in place of the title, as cue.nvim does.
  const rest = o.mixed ? t.fg("muted", r.scope) : t.fg("muted", r.title)
  const tasks = o.tasks ? taskCell(t, o.tasks.get(r.address)) : ""
  if (o.tasks) return clip(`${tasks} ${age} ${pin}${hereMark}${name} ${archived}${rest}`, o.width)
  return clip(`${pin}${hereMark}${name} ${age} ${archived}${rest}`, o.width)
}
