import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import { BOLD, C, commitAuthorWidth, commitCells, fit, RESET, treeDirLine } from "./changes.js";
import { type Commit, listCommits } from "./commits.js";
import { parentRow, type TreeRow, visibleRows } from "./file-tree.js";
import { run } from "./git.js";
import { age } from "./prs.js";
import { type BranchBase, branchBase, defaultBase } from "./source.js";
import type { WorktreeEntry } from "./worktrees-source.js";

const NORMAL = "\x1b[22m";

export interface WorktreeRow extends WorktreeEntry {
  repo: string;
  repoSlug: string;
  context: string | null;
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

function branchContext(repo: string, branch: string | null): string | null {
  if (branch === null) return null;
  try {
    const value = run(repo, ["config", `branch.${branch}.cue-context`]).trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

function rowContext(repo: string, branch: string | null, links: ReadonlyMap<string, string> | undefined): string | null {
  if (links === undefined) return branchContext(repo, branch);
  return branch === null ? null : (links.get(branch) ?? null);
}

export function worktreeRow(
  repo: string,
  entry: WorktreeEntry,
  fallback?: BranchBase,
  slug: string = repo,
  links?: ReadonlyMap<string, string>,
): WorktreeRow {
  let error = false;
  const fail = (): void => {
    error = true;
  };
  const base = attempt(() => branchBase(repo, entry.branch, fallback), { ref: null, source: "none", rev: null } as BranchBase, fail);
  let ahead: number | null = null;
  let behind: number | null = null;
  if (base.rev !== null) {
    const ref = base.rev;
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
  return { ...entry, repo, repoSlug: slug, context: rowContext(repo, entry.branch, links), base, ahead, behind, dirty, lastCommit, error };
}

/** Commits of the row's branch ahead of its base, newest first; empty when nothing is ahead. */
export function worktreeCommits(row: WorktreeRow): Commit[] {
  if (row.prunable) return [];
  if (row.base.source === "broken") throw new Error(`branch.${row.branch ?? ""}.base = ${row.base.ref ?? ""} does not resolve`);
  if (row.base.rev === null || row.ahead === 0) return [];
  const base = run(row.path, ["merge-base", row.base.rev, row.head]).trim();
  return listCommits(row.path, base, row.head, false);
}

export function worktreeRows(
  repo: string,
  entries: readonly WorktreeEntry[],
  slug: string = repo,
  links?: ReadonlyMap<string, string>,
): WorktreeRow[] {
  const fallback = defaultBase(repo);
  return sortByLastCommit(entries.map((e) => worktreeRow(repo, e, fallback, slug, links)));
}

export function sortByLastCommit(rows: WorktreeRow[]): WorktreeRow[] {
  const time = (r: WorktreeRow): number => Date.parse(r.lastCommit) || 0;
  return [...rows].sort((a, b) => time(b) - time(a));
}

/** Rows of one repository in project mode, headed by its short name. */
export interface RepoGroup {
  slug: string;
  name: string;
  rows: WorktreeRow[];
}

/** Groups rows by repository: root checkout first, then by last commit; groups by their newest commit. */
export function groupByRepo(rows: readonly WorktreeRow[]): RepoGroup[] {
  const time = (r: WorktreeRow): number => Date.parse(r.lastCommit) || 0;
  const bySlug = new Map<string, WorktreeRow[]>();
  for (const row of rows) bySlug.set(row.repoSlug, [...(bySlug.get(row.repoSlug) ?? []), row]);
  const groups = [...bySlug].map(([slug, members]) => ({
    slug,
    name: slug.split("/").pop() ?? slug,
    rows: [...members.filter((r) => r.root), ...sortByLastCommit(members.filter((r) => !r.root))],
    newest: Math.max(...members.map(time)),
  }));
  return groups.sort((a, b) => b.newest - a.newest).map(({ slug, name, rows }) => ({ slug, name, rows }));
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

/** Project mode of the worktrees view: rows span the project's repositories. */
export interface WorktreesProject {
  address: string;
  subtree: ReadonlySet<string>;
}

/** True when the row's branch is linked to a context in the project subtree. */
export function inProject(row: WorktreeRow, project: WorktreesProject): boolean {
  return row.context !== null && project.subtree.has(row.context);
}

export interface WorktreesOptions {
  repo: string;
  project?: WorktreesProject;
  onQuit: () => void;
  onOpen: (row: WorktreeRow) => void;
  onRefresh: () => WorktreeRow[] | Promise<WorktreeRow[]>;
  onCopy: (text: string) => void;
  onShell: (path: string, name: string) => void;
  onPull?: (row: WorktreeRow) => Promise<string>;
  requestRender?: () => void;
  commits?: (row: WorktreeRow) => Commit[];
  onOpenCommit?: (row: WorktreeRow, sha: string) => void;
}

const MIN_PANE_TOTAL = 20;

export class WorktreesView implements Component {
  private readonly opts: WorktreesOptions;
  private all: WorktreeRow[] = [];
  private rows: WorktreeRow[] = [];
  private onlyProject = true;
  private tree: TreeRow[] = [];
  private readonly collapsed = new Set<string>();
  private cursor = 0;
  private offset = 0;
  private lastHeight = 20;
  private note = "";
  private notice: { text: string; error: boolean } | null = null;
  private commitsPane = true;
  private paneFocus = false;
  private commitCursor = 0;
  private loadSeq = 0;
  private paneOffset = 0;
  private readonly pulling = new Set<string>();
  private readonly commitCache = new Map<string, { commits: Commit[]; error: string | null }>();

  constructor(opts: WorktreesOptions) {
    this.opts = opts;
  }

  invalidate(): void {}

  setNote(note: string): void {
    this.note = note;
  }

  setRows(rows: WorktreeRow[]): void {
    this.all = rows;
    this.applyFilter();
  }

  private applyFilter(): void {
    const project = this.opts.project;
    const before = this.lines();
    const key = before.length === 0 ? null : this.lineKey(before[this.cursor]);
    if (project === undefined) {
      this.rows = this.all;
      this.tree = this.all.map((r, index) => ({ kind: "file", depth: 0, name: r.path, index }));
    } else {
      const shown = this.onlyProject ? this.all.filter((r) => inProject(r, project)) : this.all;
      const groups = groupByRepo(shown);
      this.rows = groups.flatMap((g) => g.rows);
      let index = 0;
      this.tree = groups.flatMap((g): TreeRow[] => [
        { kind: "dir", depth: 0, name: g.name, path: g.slug },
        ...g.rows.map((r): TreeRow => ({ kind: "file", depth: 1, name: r.path, index: index++ })),
      ]);
    }
    const lines = this.lines();
    const found = key === null ? -1 : lines.findIndex((l) => this.lineKey(l) === key);
    if (found >= 0) this.cursor = found;
    else if (key === null) this.cursor = Math.max(0, lines.findIndex((l) => l.kind === "file"));
    else this.cursor = Math.min(this.cursor, Math.max(0, lines.length - 1));
  }

  private lines(): TreeRow[] {
    return visibleRows(this.tree, this.collapsed);
  }

  private lineKey(line: TreeRow | undefined): string {
    if (line === undefined) return "";
    return line.kind === "dir" ? `d:${line.path}` : `f:${this.rows[line.index]?.path ?? ""}`;
  }

  private currentLine(): TreeRow | undefined {
    return this.lines()[this.cursor];
  }

  selected(): WorktreeRow | undefined {
    const line = this.currentLine();
    return line?.kind === "file" ? this.rows[line.index] : undefined;
  }

  private fold(): void {
    const lines = this.lines();
    const line = lines[this.cursor];
    if (line?.kind === "dir" && !this.collapsed.has(line.path)) {
      this.collapsed.add(line.path);
      return;
    }
    const p = parentRow(lines, this.cursor);
    if (p >= 0) this.move(p);
  }

  private unfold(): void {
    const line = this.currentLine();
    if (line?.kind !== "dir") return;
    if (this.collapsed.has(line.path)) this.collapsed.delete(line.path);
    else this.move(this.cursor + 1);
  }

  private toggle(): void {
    const line = this.currentLine();
    if (line?.kind !== "dir") return;
    if (this.collapsed.has(line.path)) this.collapsed.delete(line.path);
    else this.collapsed.add(line.path);
  }

  handleEscape(): boolean {
    if (!this.paneFocus) return false;
    this.paneFocus = false;
    return true;
  }

  private paneShown(): boolean {
    return this.commitsPane && this.opts.commits !== undefined && (process.stdout.rows ?? 40) >= MIN_PANE_TOTAL;
  }

  private selectedCommits(): { commits: Commit[]; error: string | null } {
    const row = this.selected();
    const load = this.opts.commits;
    if (row === undefined || load === undefined) return { commits: [], error: null };
    const key = `${row.path}\0${row.head}`;
    let entry = this.commitCache.get(key);
    if (entry === undefined) {
      try {
        entry = { commits: load(row), error: null };
      } catch (e) {
        entry = { commits: [], error: e instanceof Error ? e.message : String(e) };
      }
      this.commitCache.set(key, entry);
    }
    return entry;
  }

  private handleCommitsInput(data: string): void {
    const commits = this.selectedCommits().commits;
    const last = Math.max(0, commits.length - 1);
    switch (data) {
      case "j":
      case "\x1b[B":
        this.commitCursor = Math.min(last, this.commitCursor + 1);
        return;
      case "k":
      case "\x1b[A":
        this.commitCursor = Math.max(0, this.commitCursor - 1);
        return;
      case "g":
        this.commitCursor = 0;
        return;
      case "G":
        this.commitCursor = last;
        return;
      case "y": {
        const c = commits[this.commitCursor];
        if (c === undefined) return;
        this.opts.onCopy(c.sha);
        this.notice = { text: `copied ${c.sha}`, error: false };
        return;
      }
      case "\r": {
        const row = this.selected();
        const c = commits[this.commitCursor];
        if (row !== undefined && c !== undefined) this.opts.onOpenCommit?.(row, c.sha);
        return;
      }
      case "\t":
        this.paneFocus = false;
        return;
      default:
        return;
    }
  }

  private move(to: number): void {
    const next = Math.max(0, Math.min(to, this.lines().length - 1));
    if (next !== this.cursor) {
      this.commitCursor = 0;
      this.paneOffset = 0;
    }
    this.cursor = next;
  }

  private step(delta: 1 | -1): void {
    const n = this.lines().length;
    if (n === 0) return;
    this.move((this.cursor + delta + n) % n);
  }

  private refresh(): void {
    this.commitCache.clear();
    let rows: WorktreeRow[] | Promise<WorktreeRow[]>;
    try {
      rows = this.opts.onRefresh();
    } catch (e) {
      this.loadFailed(++this.loadSeq, e);
      return;
    }
    this.load(rows);
  }

  /** Shows rows once they arrive, unless a newer load has started meanwhile. */
  load(rows: WorktreeRow[] | Promise<WorktreeRow[]>): void {
    const seq = ++this.loadSeq;
    if (Array.isArray(rows)) {
      this.loaded(seq, rows);
      return;
    }
    rows.then(
      (r) => this.loaded(seq, r),
      (e: unknown) => this.loadFailed(seq, e),
    ).finally(() => this.opts.requestRender?.());
  }

  private loaded(seq: number, rows: WorktreeRow[]): void {
    if (seq !== this.loadSeq) return;
    this.setRows(rows);
    this.notice = null;
  }

  private loadFailed(seq: number, e: unknown): void {
    if (seq !== this.loadSeq) return;
    this.notice = { text: `refresh failed: ${e instanceof Error ? e.message : String(e)}`, error: true };
  }

  private act(verb: string, run: (row: WorktreeRow) => string): void {
    const row = this.selected();
    if (row === undefined) {
      if (this.currentLine()?.kind === "dir") return;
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

  private pull(): void {
    const onPull = this.opts.onPull;
    const row = this.selected();
    if (onPull === undefined || row === undefined) return;
    const label = rowLabel(row);
    if (this.pulling.has(row.path)) {
      this.notice = { text: `already pulling ${label}`, error: false };
      return;
    }
    this.pulling.add(row.path);
    this.notice = { text: `pulling ${label}...`, error: false };
    void onPull(row).then(
      (text) => this.pulled(row.path, { text, error: false }),
      (e: unknown) => this.pulled(row.path, { text: `pull ${label} failed: ${e instanceof Error ? e.message : String(e)}`, error: true }),
    );
  }

  private pulled(path: string, notice: { text: string; error: boolean }): void {
    this.pulling.delete(path);
    this.refresh();
    if (this.notice === null) this.notice = notice;
    this.opts.requestRender?.();
  }

  handleInput(data: string): void {
    this.notice = null;
    if (data === "C") {
      this.commitsPane = !this.commitsPane;
      this.paneFocus = false;
      return;
    }
    if (data === "q" || data === "\x03") {
      this.opts.onQuit();
      return;
    }
    if (this.paneFocus && this.paneShown()) {
      this.handleCommitsInput(data);
      return;
    }
    if (data === "\t") {
      if (this.paneShown() && this.selectedCommits().commits.length > 0) this.paneFocus = true;
      return;
    }
    switch (data) {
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
        this.move(this.lines().length - 1);
        return;
      case "\x04":
      case "\x1b[6~":
        this.move(this.cursor + Math.floor(this.lastHeight / 2));
        return;
      case "\x15":
      case "\x1b[5~":
        this.move(this.cursor - Math.floor(this.lastHeight / 2));
        return;
      case "r":
        this.refresh();
        return;
      case "f":
        if (this.opts.project === undefined) return;
        this.onlyProject = !this.onlyProject;
        this.commitCursor = 0;
        this.paneOffset = 0;
        this.applyFilter();
        return;
      case "u":
        this.pull();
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
      case "\x1b[D":
        if (this.opts.project !== undefined) this.fold();
        return;
      case "\x1b[C":
        if (this.opts.project !== undefined) this.unfold();
        return;
      case "\r": {
        const row = this.selected();
        if (row === undefined) this.toggle();
        else this.opts.onOpen(row);
        return;
      }
      default:
        return;
    }
  }

  private renderRow(row: WorktreeRow, selected: boolean, width: number, now: number, w: ColumnWidths, indent: string): string {
    const marker = selected ? `${C.accent}▌` : " ";
    const bg = selected ? C.selBg : "";
    const project = this.opts.project;
    const faded = project !== undefined && !row.root && !inProject(row, project);
    const style = (s: string): string => (faded ? C.faint : s);
    const nameStyle = row.branch === null ? C.dim : row.root ? C.add : C.text;
    const line =
      marker +
      bg +
      indent +
      cell(style(nameStyle), rowLabel(row), w.name) +
      cell(style(C.mod), rowTag(row), w.tag) +
      cell(style(C.mod), dirtyCell(row), w.dirty, "right") +
      cell(style(row.base.source === "broken" ? C.del : C.dim), rowBase(row), w.base) +
      cell(style(C.dim), countCell("↑", row.ahead), w.ahead, "right") +
      cell(style(C.dim), countCell("↓", row.behind), w.behind, "right") +
      `${style(C.dim)}${age(row.lastCommit, now).padStart(4)}` +
      (project === undefined || row.context === null ? "" : `  ${style(C.dim)}${row.context}`);
    return `${bg}${fit(line, width)}${RESET}`;
  }

  private renderCommitsPane(height: number, width: number): string[] {
    const { commits, error } = this.selectedCommits();
    const out: string[] = [];
    const label = this.paneFocus ? C.accent : C.text;
    out.push(C.barBg + fit(` ${label}${BOLD}Commits${RESET}${C.barBg} ${C.dim}${commits.length}`, width) + RESET);
    if (error !== null) out.push(fit(` ${C.del}${error}`, width) + RESET);
    const listH = height - 1;
    if (this.commitCursor < this.paneOffset) this.paneOffset = this.commitCursor;
    if (this.commitCursor >= this.paneOffset + listH) this.paneOffset = this.commitCursor - listH + 1;
    const authorW = commitAuthorWidth(commits);
    for (let i = this.paneOffset; i < commits.length && out.length < height; i++) {
      const on = this.paneFocus && i === this.commitCursor;
      const bg = on ? C.selBg : "";
      const marker = on ? `${C.accent}▌` : " ";
      const text = on ? `${C.text}${BOLD}` : C.text;
      out.push(bg + fit(`${marker}${commitCells(commits[i] as Commit, authorW, text)}`, width) + RESET);
    }
    while (out.length < height) out.push("");
    return out;
  }

  render(width: number): string[] {
    const total = Math.max(8, process.stdout.rows ?? 40);
    const paneH = this.paneShown() ? Math.max(6, Math.floor((total - 3) / 3)) : 0;
    const bodyH = total - 3 - paneH;
    this.lastHeight = bodyH;
    const now = Date.now();
    const out: string[] = [];
    out.push(C.titleBg + fit(` ${C.text}${BOLD}Worktrees`, width) + RESET);
    const project = this.opts.project;
    const scope = project === undefined
      ? `${C.dim}${this.opts.repo}   ${C.text}${this.rows.length - this.rows.filter((r) => r.root).length} linked`
      : `${C.text}${project.address}   ${this.all.filter((r) => !r.root && inProject(r, project)).length} in project   ${this.onlyProject ? "project" : "all"}`;
    const meta = ` ${scope}${this.note === "" ? "" : `  ${C.dim}${this.note}`}`;
    out.push(C.barBg + fit(meta, width) + RESET);

    const lines = this.lines();
    let top = this.cursor;
    if (lines[top]?.kind === "file") while (top > 0 && lines[top - 1]?.kind === "dir") top--;
    if (top < this.offset) this.offset = top;
    if (this.cursor >= this.offset + bodyH) this.offset = this.cursor - bodyH + 1;
    const widths = columnWidths(this.rows);
    const body: string[] = [];
    for (let i = this.offset; i < lines.length && body.length < bodyH; i++) {
      const line = lines[i] as TreeRow;
      const on = i === this.cursor;
      body.push(line.kind === "dir"
        ? treeDirLine(line, this.collapsed.has(line.path), on, on ? `${C.accent}▌` : " ", width, `${C.ren}${BOLD}`)
        : this.renderRow(this.rows[line.index] as WorktreeRow, on, width, now, widths, "  ".repeat(line.depth)));
    }
    while (body.length < bodyH) body.push("");
    out.push(...body);
    if (paneH > 0) out.push(...this.renderCommitsPane(paneH, width));

    const k = (key: string, label: string): string => `${C.text}${key}${C.dim} ${label}  `;
    const pane = this.opts.commits === undefined ? "" : k("C", this.commitsPane ? "hide commits" : "commits");
    const keys = this.paneFocus && this.paneShown()
      ? ` ${k("j/k", "commit")}${k("enter", "show")}${k("y", "copy hash")}${pane}${k("tab/esc", "back")}`
      : ` ${k("j/k", "move")}${k("enter", "open")}${this.opts.project === undefined ? "" : k("←/→", "fold")}${this.paneShown() ? k("tab", "commits") : ""}${this.opts.onPull === undefined ? "" : k("u", "pull")}${k("y", "copy branch")}${k("p", "copy path")}${k("t", "tmux window")}${this.opts.project === undefined ? "" : k("f", this.onlyProject ? "all" : "project only")}${k("r", "refresh")}${pane}${k("q", "quit")}`;
    const pos = lines.length > 0 ? `${this.cursor + 1}/${lines.length} ` : "";
    const room = Math.max(1, width - pos.length - 2);
    const left = this.notice === null ? keys : ` ${this.notice.error ? C.del : C.add}${this.notice.text}`;
    const gap = Math.max(1, width - visibleWidth(left) - pos.length);
    out.push(C.barBg + fit(`${left}${C.barBg}${" ".repeat(gap)}${C.dim}${pos}`, width) + RESET);
    return out;
  }
}
