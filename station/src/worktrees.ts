import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { BOLD, C, fit, RESET } from "./changes.js";
import { run } from "./git.js";
import { age } from "./prs.js";
import { type BranchBase, branchBase, defaultBase } from "./source.js";
import type { WorktreeEntry } from "./worktrees-source.js";

const NORMAL = "\x1b[22m";

export interface WorktreeRow extends WorktreeEntry {
  base: BranchBase;
  ahead: number | null;
  behind: number | null;
  dirty: number;
  lastCommit: string;
  error: boolean;
}

function attempt<T>(f: () => T, fallback: T, failed: () => void): T {
  try {
    return f();
  } catch {
    failed();
    return fallback;
  }
}

export function worktreeRow(repo: string, entry: WorktreeEntry, fallback?: BranchBase): WorktreeRow {
  let error = false;
  const fail = (): void => {
    error = true;
  };
  const base = attempt(() => branchBase(repo, entry.branch, fallback), { ref: null, source: "none" } as BranchBase, fail);
  let ahead: number | null = null;
  let behind: number | null = null;
  if (base.ref !== null && base.source !== "broken") {
    const ref = base.ref;
    const counts = attempt(
      () => run(repo, ["rev-list", "--left-right", "--count", `${ref}...${entry.head}`]).trim().split(/\s+/),
      null,
      fail,
    );
    if (counts !== null) {
      ahead = Number(counts[1] ?? 0);
      behind = Number(counts[0] ?? 0);
    }
  }
  const dirty = entry.prunable
    ? 0
    : attempt(() => run(entry.path, ["status", "--porcelain"]).split("\n").filter((l) => l !== "").length, 0, fail);
  const lastCommit = attempt(() => run(repo, ["log", "-1", "--format=%cI", entry.head]).trim(), "", fail);
  return { ...entry, base, ahead, behind, dirty, lastCommit, error };
}

export function worktreeRows(repo: string, entries: readonly WorktreeEntry[]): WorktreeRow[] {
  const fallback = defaultBase(repo);
  return sortByLastCommit(entries.map((e) => worktreeRow(repo, e, fallback)));
}

export function sortByLastCommit(rows: WorktreeRow[]): WorktreeRow[] {
  const time = (r: WorktreeRow): number => Date.parse(r.lastCommit) || 0;
  return [...rows].sort((a, b) => time(b) - time(a));
}

export function rowBase(row: WorktreeRow): string {
  switch (row.base.source) {
    case "config":
    case "local":
      return row.base.ref ?? "";
    case "broken":
      return `${row.base.ref ?? ""}?`;
    default:
      return "";
  }
}

export function countCell(arrow: string, n: number | null): string {
  return n !== null && n > 0 ? `${arrow}${n}` : "";
}

export function dirtyCell(row: WorktreeRow): string {
  return row.dirty > 0 ? `*${row.dirty}` : "";
}

interface ColumnWidths {
  name: number;
  tag: number;
  dirty: number;
  base: number;
  ahead: number;
  behind: number;
}

function columnWidths(rows: readonly WorktreeRow[]): ColumnWidths {
  const max = (f: (r: WorktreeRow) => string): number => Math.max(0, ...rows.map((r) => f(r).length));
  return {
    name: Math.min(48, max(rowLabel)),
    tag: max(rowTag),
    dirty: max(dirtyCell),
    base: Math.min(32, max(rowBase)),
    ahead: max((r) => countCell("↑", r.ahead)),
    behind: max((r) => countCell("↓", r.behind)),
  };
}

function cell(style: string, text: string, w: number, align: "left" | "right" = "left"): string {
  if (w === 0) return "";
  const shown = text.length > w ? `${text.slice(0, w - 1)}…` : text;
  const pad = " ".repeat(w - shown.length);
  return `${style}${align === "left" ? shown + pad : pad + shown}${NORMAL}  `;
}

export function rowLabel(row: WorktreeRow): string {
  if (row.branch !== null) return row.branch;
  return row.head.slice(0, 7);
}

export function rowTag(row: WorktreeRow): string {
  if (row.prunable) return "prunable";
  if (row.error) return "error";
  if (row.locked) return "locked";
  return "";
}

export interface WorktreesOptions {
  repo: string;
  onQuit: () => void;
  onOpen: (row: WorktreeRow) => void;
  onRefresh: () => WorktreeRow[];
  onCopy: (text: string) => void;
  onShell: (path: string, name: string) => void;
}

export class WorktreesView implements Component {
  private readonly opts: WorktreesOptions;
  private rows: WorktreeRow[] = [];
  private cursor = 0;
  private offset = 0;
  private lastHeight = 20;
  private note = "";
  private notice: { text: string; error: boolean } | null = null;

  constructor(opts: WorktreesOptions) {
    this.opts = opts;
  }

  invalidate(): void {}

  setNote(note: string): void {
    this.note = note;
  }

  setRows(rows: WorktreeRow[]): void {
    const selected = this.selected()?.path;
    const index = selected === undefined ? -1 : rows.findIndex((r) => r.path === selected);
    this.rows = rows;
    this.cursor = index >= 0 ? index : Math.min(this.cursor, Math.max(0, rows.length - 1));
  }

  selected(): WorktreeRow | undefined {
    return this.rows[this.cursor];
  }

  private move(to: number): void {
    this.cursor = Math.max(0, Math.min(to, this.rows.length - 1));
  }

  private step(delta: 1 | -1): void {
    const n = this.rows.length;
    if (n === 0) return;
    this.cursor = (this.cursor + delta + n) % n;
  }

  private refresh(): void {
    try {
      this.setRows(this.opts.onRefresh());
      this.notice = null;
    } catch (e) {
      this.notice = { text: `refresh failed: ${e instanceof Error ? e.message : String(e)}`, error: true };
    }
  }

  private act(verb: string, run: (row: WorktreeRow) => string): void {
    const row = this.selected();
    if (row === undefined) {
      this.notice = { text: `${verb} failed: no worktree selected`, error: true };
      return;
    }
    try {
      this.notice = { text: run(row), error: false };
    } catch (e) {
      this.notice = { text: `${verb} failed: ${e instanceof Error ? e.message : String(e)}`, error: true };
    }
  }

  private copy(text: (row: WorktreeRow) => string): void {
    this.act("copy", (row) => {
      const value = text(row);
      this.opts.onCopy(value);
      return `copied ${value}`;
    });
  }

  handleInput(data: string): void {
    this.notice = null;
    switch (data) {
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      case "j":
      case "\x1b[B":
        this.step(1);
        return;
      case "k":
      case "\x1b[A":
        this.step(-1);
        return;
      case "g":
        this.move(0);
        return;
      case "G":
        this.move(this.rows.length - 1);
        return;
      case "\x04":
      case "\x1b[6~":
        this.move(this.cursor + Math.floor(this.lastHeight / 2));
        return;
      case "\x15":
      case "\x1b[5~":
        this.move(this.cursor - Math.floor(this.lastHeight / 2));
        return;
      case "R":
      case "r":
        this.refresh();
        return;
      case "y":
        this.copy((row) => row.branch ?? row.head);
        return;
      case "p":
        this.copy((row) => row.path);
        return;
      case "t":
        this.act("shell", (row) => {
          this.opts.onShell(row.path, rowLabel(row));
          return `opened tmux window ${rowLabel(row)}`;
        });
        return;
      case "\r":
      case "o": {
        const row = this.selected();
        if (row !== undefined) this.opts.onOpen(row);
        return;
      }
      default:
        return;
    }
  }

  private renderRow(row: WorktreeRow, selected: boolean, width: number, now: number, w: ColumnWidths): string {
    const marker = selected ? `${C.accent}▌` : " ";
    const bg = selected ? C.selBg : "";
    const nameStyle = row.branch === null ? C.dim : row.root ? C.ren : C.text;
    const line =
      marker +
      bg +
      cell(nameStyle, rowLabel(row), w.name) +
      cell(C.mod, rowTag(row), w.tag) +
      cell(C.mod, dirtyCell(row), w.dirty, "right") +
      cell(row.base.source === "broken" ? C.del : C.dim, rowBase(row), w.base) +
      cell(C.dim, countCell("↑", row.ahead), w.ahead, "right") +
      cell(C.dim, countCell("↓", row.behind), w.behind, "right") +
      `${C.dim}${age(row.lastCommit, now).padStart(4)}`;
    return `${bg}${fit(line, width)}${RESET}`;
  }

  render(width: number): string[] {
    const total = Math.max(8, process.stdout.rows ?? 40);
    const bodyH = total - 3;
    this.lastHeight = bodyH;
    const now = Date.now();
    const out: string[] = [];
    out.push(C.titleBg + fit(` ${C.text}${BOLD}Worktrees`, width) + RESET);
    const linked = this.rows.length - this.rows.filter((r) => r.root).length;
    const meta = ` ${C.dim}${this.opts.repo}   ${C.text}${linked} linked${this.note === "" ? "" : `  ${C.dim}${this.note}`}`;
    out.push(C.barBg + fit(meta, width) + RESET);

    if (this.cursor < this.offset) this.offset = this.cursor;
    if (this.cursor >= this.offset + bodyH) this.offset = this.cursor - bodyH + 1;
    const widths = columnWidths(this.rows);
    const body: string[] = [];
    for (let i = this.offset; i < this.rows.length && body.length < bodyH; i++) {
      body.push(this.renderRow(this.rows[i] as WorktreeRow, i === this.cursor, width, now, widths));
    }
    while (body.length < bodyH) body.push("");
    out.push(...body);

    const keys = ` ${C.text}j/k${C.dim} move  ${C.text}enter${C.dim} open  ${C.text}y${C.dim} copy branch  ${C.text}p${C.dim} copy path  ${C.text}t${C.dim} tmux window  ${C.text}R${C.dim} refresh  ${C.text}q${C.dim} quit`;
    const pos = this.rows.length > 0 ? `${this.cursor + 1}/${this.rows.length} ` : "";
    const room = Math.max(1, width - pos.length - 2);
    const left = this.notice === null ? keys : ` ${this.notice.error ? C.del : C.add}${this.notice.text}`;
    const gap = Math.max(1, width - visibleWidth(left) - pos.length);
    out.push(C.barBg + fit(`${left}${C.barBg}${" ".repeat(gap)}${C.dim}${pos}`, width) + RESET);
    return out;
  }
}
