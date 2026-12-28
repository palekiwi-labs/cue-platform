import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent"
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { relativeAge } from "./browser/model"
import { PRIORITY_COLORS, PRIORITY_ICONS, STATUS_COLORS } from "./task-reader/tasks"
import { cueBestEffort } from "./commands/common"
import { currentWorkdir } from "./lib/session-workdir"
import { meta } from "./lib/metadata"

export const HEADER_TASKS = 20

const LOGO = [
  "┌─┐┬ ┬┌─┐  ┌─┐┬  ┌─┐┌┬┐┌─┐┌─┐┬─┐┌┬┐",
  "│  │ │├┤   ├─┘│  ├─┤ │ ├┤ │ │├┬┘│││",
  "└─┘└─┘└─┘  ┴  ┴─┘┴ ┴ ┴ └  └─┘┴└─┴ ┴",
]

export interface Revision {
  hash: string
  branch?: string
  dirty: boolean
}

/** The git revision of a checkout; undefined outside a git work tree. */
export function readRevision(dir: string): Revision | undefined {
  const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" })
  const head = git("rev-parse", "--short", "HEAD")
  if (head.status !== 0) return undefined
  const branch = git("symbolic-ref", "--short", "-q", "HEAD")
  const status = git("status", "--porcelain")
  return {
    hash: head.stdout.trim(),
    branch: branch.status === 0 ? branch.stdout.trim() : undefined,
    dirty: status.status === 0 && status.stdout.trim() !== "",
  }
}

export function revisionText(rev: Revision | undefined): string {
  if (!rev) return "cue-platform (revision unknown)"
  const where = [rev.branch ?? "detached", ...(rev.dirty ? ["+dirty"] : [])].join(", ")
  return `cue-platform ${rev.hash} (${where})`
}

const LOADED_REVISION = readRevision(resolve(dirname(fileURLToPath(import.meta.url)), "../.."))

/** A task as the header lists it. */
export interface HeaderTask {
  slug: string
  context: string
  status: string
  priority: string
  createdAt: number
}

const STATUS_LABELS: Record<string, string> = { "in-progress": "wip", open: "open" }

/** Open and in-progress tasks from `cue list --frontmatter` JSON: wip first, each newest first. */
export function headerTasks(json: string, limit: number): HeaderTask[] {
  let rows: unknown
  try {
    rows = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  return rows
    .flatMap((r): HeaderTask[] => {
      const fm = r?.frontmatter ?? {}
      const status = meta(fm, "status") ?? ""
      if (!(status in STATUS_LABELS)) return []
      return [{
        slug: String(r.name ?? "").replace(/\.md$/, ""),
        context: String(r.context ?? ""),
        status,
        priority: meta(fm, "priority") ?? "normal",
        createdAt: Number(fm.created_at) || 0,
      }]
    })
    .sort((a, b) => (a.status === b.status ? b.createdAt - a.createdAt : a.status === "in-progress" ? -1 : 1))
    .slice(0, limit)
}

export function headerLines(
  t: Theme,
  width: number,
  revision: Revision | undefined,
  tasks: HeaderTask[] | undefined,
  now: number,
): string[] {
  const fit = (s: string) => truncateToWidth(s, width, "…")
  const logo = LOGO.every((l) => visibleWidth(l) + 2 <= width)
    ? LOGO.map((l) => "  " + t.fg("accent", l))
    : ["  " + t.bold(t.fg("accent", "cue platform"))]
  const out = ["", ...logo, "  " + t.fg("dim", revisionText(revision)), ""]
  if (tasks === undefined) {
    out.push("  " + t.fg("dim", "loading…"), "")
    return out
  }
  if (tasks.length === 0) return out
  out.push("  repo tasks")
  const slugWidth = Math.max(...tasks.map((k) => visibleWidth(k.slug)))
  for (const k of tasks) {
    const age = t.fg("muted", relativeAge(k.createdAt, now).padStart(4))
    const status = t.fg(STATUS_COLORS[k.status] as Parameters<Theme["fg"]>[0], STATUS_LABELS[k.status]!.padEnd(4))
    const icon = PRIORITY_ICONS[k.priority]
    const mark = icon ? t.fg(PRIORITY_COLORS[k.priority] as Parameters<Theme["fg"]>[0], icon) : " "
    const slug = k.slug + " ".repeat(slugWidth - visibleWidth(k.slug))
    out.push(fit(`  ${age}  ${status} ${mark} ${slug}  ${t.fg("dim", k.context)}`))
  }
  out.push("")
  return out
}

/** Replace pi's startup banner with the cue platform header. */
export function registerWelcomeHeader(pi: ExtensionAPI): void {
  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    if (ctx.mode !== "tui") return
    let tasks: HeaderTask[] | undefined
    let rerender: (() => void) | undefined
    ctx.ui.setHeader((tui, theme) => {
      rerender = () => tui.requestRender()
      return {
        render: (width: number) => headerLines(theme, width, LOADED_REVISION, tasks, Math.floor(Date.now() / 1000)),
        invalidate() {},
      }
    })
    void cueBestEffort(pi, currentWorkdir(ctx), ["list", "--scope", "repo", "--type", "task", "--frontmatter"], "[]")
      .then((json) => {
        tasks = headerTasks(json, HEADER_TASKS)
        rerender?.()
      })
  })
}
