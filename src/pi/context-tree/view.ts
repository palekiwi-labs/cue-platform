import type { Theme } from "@earendil-works/pi-coding-agent"
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui"
import type { Kind, Mark, TreeNode } from "./model"

type Color = Parameters<Theme["fg"]>[0]

const KIND_WIDTH = 10
const NAME_WIDTH = 64
const TOKEN_WIDTH = 6

const KIND_COLOR: Record<Kind, Color> = {
  group: "accent",
  section: "mdLink",
  tag: "muted",
  text: "muted",
  tool: "warning",
  file: "syntaxString",
  skill: "syntaxVariable",
  user: "accent",
  assistant: "success",
  result: "muted",
  patch: "warning",
  thinking: "dim",
  call: "warning",
}

/** Gap between pi's figure and the tree total, as a share of pi's figure. */
export function gapLevel(share: number): Color {
  const abs = Math.abs(share)
  if (abs < 0.03) return "dim"
  if (abs <= 0.08) return "warning"
  return "error"
}

/** One header line: pi's figure, the tree total and the gap between them. */
export function headerLine(t: Theme, reported: number | undefined, total: number): string {
  const head = t.fg("accent", t.bold("context tree"))
  const tree = `tree ${fmtTokens(total)}`
  if (!reported) return `${head}   ${tree}`
  const gap = reported - total
  const share = gap / reported
  const gapText = `gap ${gap < 0 ? "-" : ""}${fmtTokens(Math.abs(gap))} (${Math.round(share * 100)}%)`
  return `${head}   pi ${fmtTokens(reported)}   ${tree}   ${t.fg(gapLevel(share), gapText)}`
}

type Row = { node: TreeNode; depth: number; path: string }

/** Token count with a k suffix from one thousand. */
export function fmtTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

const MARK_COLOR: Record<Mark, "accent" | "warning" | "success" | "muted"> = {
  injected: "accent",
  patched: "warning",
  changed: "warning",
  new: "success",
}

/** Full-screen tree of one model request; enter opens a node's content. */
export class ContextTreeView {
  private open = new Set<string>()
  private cursor = 0
  private scroll = 0
  private reading?: { node: TreeNode; lines: string[]; top: number; width: number }

  constructor(
    private theme: Theme,
    private rows: () => number,
    private roots: TreeNode[],
    private header: (t: Theme) => string,
  ) {
    roots.forEach((_, i) => this.open.add(String(i)))
  }

  private visible(): Row[] {
    const out: Row[] = []
    const walk = (nodes: TreeNode[], depth: number, prefix: string) =>
      nodes.forEach((node, i) => {
        const path = prefix === "" ? String(i) : `${prefix}.${i}`
        out.push({ node, depth, path })
        if (node.children && this.open.has(path)) walk(node.children, depth + 1, path)
      })
    walk(this.roots, 0, "")
    return out
  }

  isReading(): boolean {
    return !!this.reading
  }

  move(d: number): void {
    if (this.reading) {
      const max = Math.max(0, this.reading.lines.length - this.body())
      this.reading.top = Math.min(max, Math.max(0, this.reading.top + d))
      return
    }
    const n = this.visible().length
    this.cursor = Math.min(n - 1, Math.max(0, this.cursor + d))
  }

  page(d: number): void {
    this.move(d * Math.max(1, this.body() - 1))
  }

  expand(): void {
    const row = this.visible()[this.cursor]
    if (row?.node.children?.length) this.open.add(row.path)
  }

  collapse(): void {
    const rows = this.visible()
    const row = rows[this.cursor]
    if (!row) return
    if (this.open.has(row.path)) {
      this.open.delete(row.path)
      return
    }
    const parent = row.path.split(".").slice(0, -1).join(".")
    const idx = rows.findIndex((r) => r.path === parent)
    if (idx >= 0) this.cursor = idx
  }

  top(): void {
    if (this.reading) this.reading.top = 0
    else this.cursor = 0
  }

  bottom(): void {
    if (this.reading) this.reading.top = Math.max(0, this.reading.lines.length - this.body())
    else this.cursor = this.visible().length - 1
  }

  /** Open every node, or close every node when all are already open. */
  toggleAll(): void {
    const all: string[] = []
    const walk = (nodes: TreeNode[], prefix: string) =>
      nodes.forEach((n, i) => {
        const path = prefix === "" ? String(i) : `${prefix}.${i}`
        if (n.children?.length) {
          all.push(path)
          walk(n.children, path)
        }
      })
    walk(this.roots, "")
    const current = this.visible()[this.cursor]?.path ?? "0"
    if (all.every((p) => this.open.has(p))) this.open.clear()
    else all.forEach((p) => this.open.add(p))
    const rows = this.visible()
    const keep = rows.findIndex((r) => r.path === current)
    this.cursor = keep >= 0 ? keep : Math.max(0, rows.findIndex((r) => r.path === current.split(".")[0]))
  }

  toggle(): void {
    const row = this.visible()[this.cursor]
    if (!row?.node.children?.length) return
    if (this.open.has(row.path)) this.open.delete(row.path)
    else this.open.add(row.path)
  }

  read(): void {
    const row = this.visible()[this.cursor]
    if (!row) return
    if (row.node.content === undefined) return this.toggle()
    this.reading = { node: row.node, lines: [], top: 0, width: -1 }
  }

  back(): boolean {
    if (!this.reading) return false
    this.reading = undefined
    return true
  }

  invalidate(): void {
    if (this.reading) this.reading.width = -1
  }

  private body(): number {
    return Math.max(3, this.rows() - 4)
  }

  private line(row: Row, selected: boolean, width: number): string {
    const t = this.theme
    const { node, depth, path } = row
    const hasKids = !!node.children?.length
    const fold = hasKids ? t.fg("dim", this.open.has(path) ? "▾ " : "▸ ") : "  "
    const marks = (node.marks ?? []).map((m) => t.fg(MARK_COLOR[m], `[${m}]`)).join(" ")
    const count = hasKids ? " " + t.fg("dim", String(node.children!.length)) : ""
    const name = depth === 0
      ? t.fg("accent", t.bold(node.label)) + count
      : t.fg(KIND_COLOR[node.kind], node.kind.padEnd(KIND_WIDTH)) + node.label + count
    const left = `${"  ".repeat(depth)}${fold}${name}${marks ? " " + marks : ""}`
    const tok = t.fg(node.counted === false ? "dim" : "muted", fmtTokens(node.tokens).padStart(TOKEN_WIDTH))
    const note = node.counted === false ? t.fg("dim", ` ${node.within ?? "in system prompt"}`) : ""
    const nameWidth = Math.max(10, Math.min(NAME_WIDTH, width - TOKEN_WIDTH - 12))
    const cut = truncateToWidth(left, nameWidth, "…")
    const out = truncateToWidth(cut + " ".repeat(Math.max(0, nameWidth - visibleWidth(cut))) + " " + tok + note, width, "", true)
    return selected ? t.bg("selectedBg", out) : out
  }

  render(width: number): string[] {
    const t = this.theme
    const body = this.body()
    if (this.reading) {
      const r = this.reading
      if (r.width !== width) {
        r.lines = (r.node.content ?? "").split("\n").flatMap((l) => (l === "" ? [""] : wrapTextWithAnsi(l, width)))
        r.width = width
      }
      const shown = r.lines.slice(r.top, r.top + body)
      const pad = Array(Math.max(0, body - shown.length)).fill("")
      return [
        truncateToWidth(t.fg("accent", t.bold(`${r.node.label}  ${fmtTokens(r.node.tokens)} tok`)), width),
        t.fg("border", "─".repeat(width)),
        ...shown.map((l) => truncateToWidth(l, width)),
        ...pad,
        t.fg("border", "─".repeat(width)),
        t.fg("dim", truncateToWidth(`lines ${r.top + 1}-${r.top + shown.length}/${r.lines.length}  j/k scroll  space/b page  g/G top/bottom  q back`, width)),
      ]
    }
    const rows = this.visible()
    if (this.cursor < this.scroll) this.scroll = this.cursor
    if (this.cursor >= this.scroll + body) this.scroll = this.cursor - body + 1
    const shown = rows.slice(this.scroll, this.scroll + body).map((r, i) => this.line(r, this.scroll + i === this.cursor, width))
    const pad = Array(Math.max(0, body - shown.length)).fill("")
    return [
      truncateToWidth(this.header(t), width),
      t.fg("border", "─".repeat(width)),
      ...shown,
      ...pad,
      t.fg("border", "─".repeat(width)),
      t.fg("dim", truncateToWidth("j/k move  g/G top/bottom  l/h open/close  space fold  z fold all  enter read  q close", width)),
    ]
  }
}
