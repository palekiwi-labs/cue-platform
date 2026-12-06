import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { homedir } from "node:os";
import { BOLD, C, fit, RESET } from "./changes.js";
import { run } from "./git.js";
import { age } from "./prs.js";
import { branchBase, type BranchBase } from "./source.js";
import type { WorktreeEntry } from "./worktrees-source.js";

export interface WorktreeRow extends WorktreeEntry {
  base: BranchBase;
  ahead: number;
  behind: number;
  dirty: number;
  lastCommit: string;
}

export function worktreeRow(repo: string, entry: WorktreeEntry): WorktreeRow {
  const base = branchBase(repo, entry.branch);
  const counts = run(repo, ["rev-list", "--left-right", "--count", `${base.ref}...${entry.head}`]).trim().split(/\s+/);
  const dirty = entry.prunable
    ? 0
    : run(entry.path, ["status", "--porcelain"]).split("\n").filter((l) => l !== "").length;
  const lastCommit = run(repo, ["log", "-1", "--format=%cI", entry.head]).trim();
  return { ...entry, base, ahead: Number(counts[1] ?? 0), behind: Number(counts[0] ?? 0), dirty, lastCommit };
}

export function worktreeRows(repo: string, entries: readonly WorktreeEntry[]): WorktreeRow[] {
  return entries.map((e) => worktreeRow(repo, e));
}

export function displayPath(path: string, home: string = homedir()): string {
  return path.startsWith(`${home}/`) ? `~/${path.slice(home.length + 1)}` : path;
}

export function rowLabel(row: WorktreeRow): string {
  if (row.branch !== null) return row.branch;
  return row.head.slice(0, 7);
}

export function rowTag(row: WorktreeRow): string {
  if (row.root) return "root";
  if (row.prunable) return "prunable";
  if (row.locked) return "locked";
  return "";
}

export interface WorktreesOptions {
  repo: string;
  onQuit: () => void;
  onOpen: (row: WorktreeRow) => void;
  onRefresh: () => WorktreeRow[];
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

  private renderRow(row: WorktreeRow, selected: boolean, width: number, now: number, nameWidth: number): string {
    const marker = selected ? `${C.accent}▌` : " ";
    const bg = selected ? C.selBg : "";
    const name = rowLabel(row);
    const nameCell = `${row.branch === null ? C.dim : C.text}${name}${" ".repeat(Math.max(0, nameWidth - name.length))}`;
    const tag = rowTag(row);
    const tagCell = tag === "" ? "" : `${tag === "root" ? C.dim : C.mod}${tag} `;
    const base = `${C.dim}base ${C.text}${row.base.ref}${C.dim}${row.base.source === "default" ? " (default)" : ""}`;
    const ahead = `${row.ahead > 0 ? C.add : C.dim}↑${row.ahead}`;
    const behind = `${row.behind > 0 ? C.mod : C.dim}↓${row.behind}`;
    const dirtyText = row.dirty > 0 ? `*${row.dirty}` : "";
    const dirty = dirtyText === "" ? "" : `${C.mod}${dirtyText}`;
    const right = `${base}  ${ahead} ${behind}  ${dirty}${" ".repeat(5 - dirtyText.length)}${age(row.lastCommit, now).padStart(4)} `;
    const rightW = visibleWidth(right);
    const leftW = 1 + nameWidth + 1 + (tag === "" ? 0 : tag.length + 1);
    const pathRoom = width - leftW - rightW - 2;
    const path = pathRoom > 8 ? `${C.dim}${fit(displayPath(row.path), pathRoom)} ` : "";
    const line = `${marker}${bg}${nameCell} ${tagCell}${path}${right}`;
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
    const nameWidth = Math.min(36, Math.max(12, ...this.rows.map((r) => rowLabel(r).length)));
    const body: string[] = [];
    for (let i = this.offset; i < this.rows.length && body.length < bodyH; i++) {
      body.push(this.renderRow(this.rows[i] as WorktreeRow, i === this.cursor, width, now, nameWidth));
    }
    while (body.length < bodyH) body.push("");
    out.push(...body);

    const keys = ` ${C.text}j/k${C.dim} move  ${C.text}enter${C.dim} open  ${C.text}R${C.dim} refresh  ${C.text}q${C.dim} quit`;
    const pos = this.rows.length > 0 ? `${this.cursor + 1}/${this.rows.length} ` : "";
    const room = Math.max(1, width - pos.length - 2);
    const left = this.notice === null ? keys : ` ${this.notice.error ? C.del : C.add}${this.notice.text}`;
    const gap = Math.max(1, width - visibleWidth(left) - pos.length);
    out.push(C.barBg + fit(`${left}${C.barBg}${" ".repeat(gap)}${C.dim}${pos}`, width) + RESET);
    return out;
  }
}
