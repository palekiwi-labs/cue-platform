import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { type Component, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { buildTree, dirsOf, middleTruncate, parentRow, treeOrder, visibleRows, type TreeRow } from "./file-tree.js";
import type { Packet, PacketChunk, PacketFile } from "./packet.js";
import { type Highlights, untab } from "./highlight.js";
import type { DiffRoundComment } from "./round.js";
import { CommentsPane, type Drafts } from "./drafts.js";
import { commitDate, type Commit } from "./commits.js";
import { chunkFingerprint, type CommentState, type DraftComment, type FoldState } from "./state.js";

export const RESET = "\x1b[0m";
export const BOLD = "\x1b[1m";
const fg = (r: number, g: number, b: number): string => `\x1b[38;2;${r};${g};${b}m`;
const bg = (r: number, g: number, b: number): string => `\x1b[48;2;${r};${g};${b}m`;

export const C = {
  text: fg(220, 223, 228),
  dim: fg(125, 133, 144),
  faint: fg(85, 92, 102),
  accent: fg(88, 166, 255),
  add: fg(126, 231, 135),
  del: fg(255, 123, 114),
  mod: fg(227, 179, 65),
  ren: fg(121, 192, 255),
  addBg: bg(18, 52, 32),
  delBg: bg(66, 24, 28),
  addNumBg: bg(24, 70, 42),
  delNumBg: bg(90, 30, 34),
  barBg: bg(22, 27, 34),
  titleBg: bg(31, 51, 82),
  fileBg: bg(33, 38, 46),
  hunkBg: bg(22, 30, 44),
  selBg: bg(38, 50, 68),
  curBg: bg(58, 78, 112),
  noteBg: bg(38, 34, 24),
};

/** `line` greyed out: every colour and background it carries is replaced by one faint foreground. */
export function faint(line: string): string {
  return C.faint + stripTerminalSequences(line) + RESET;
}

const GUTTER = 12;

type Row =
  | { kind: "file"; file: number }
  | { kind: "hunk"; chunk: number }
  | { kind: "folded"; chunk: number; lines: number; comments: number }
  | LineRow
  | { kind: "comment"; chunk: number; id: string; head: boolean; text: string }
  | { kind: "note"; file: number; text: string }
  | { kind: "blank" };

interface LineNumbers {
  oldNo: number | null;
  newNo: number | null;
  pos: number;
}

interface LineRow extends LineNumbers {
  kind: "line";
  chunk: number;
  index: number;
  sign: string;
  text: string;
}

interface Stop {
  file: number;
  chunk: number | null;
}

type Item = { chunk: number; line: number } | { chunk: number; comment: string };

interface CommentEntry {
  comment: DraftComment;
  chunk: number | null;
}

export interface ComposeRequest {
  title: string;
  text: string;
}

export interface ChangesOptions {
  title: string;
  subtitle: string;
  packet: Packet;
  folds: FoldState;
  comments: CommentState;
  highlights?: Highlights;
  headMatches: boolean;
  onQuit: () => void;
  quitLabel?: string;
  onFolds: (folds: FoldState) => void;
  onComments: (comments: CommentState) => void;
  onCompose: (request: ComposeRequest, done: (text: string | null) => void) => void;
  onOpen: (file: PacketFile, line: number) => void;
  drafts: Drafts;
  onCopy: (text: string) => void;
  repoPath: string;
  onRefresh?: () => void;
  onChat?: () => void;
  commits?: () => Commit[];
  onCommit?: (sha: string) => { packet: Packet; highlights?: Highlights };
}

/** A newer state of the reviewed range, swapped into an open changes view. */
export interface ChangesUpdate {
  title: string;
  subtitle: string;
  packet: Packet;
  highlights?: Highlights;
  headMatches: boolean;
  comments?: CommentState;
  folds?: FoldState;
}

function statusLetter(f: PacketFile): string {
  switch (f.status) {
    case "added":
      return `${C.add}A`;
    case "deleted":
      return `${C.del}D`;
    case "renamed":
      return `${C.ren}R`;
    default:
      return `${C.mod}M`;
  }
}

export function fit(text: string, width: number): string {
  if (width <= 0) return "";
  return truncateToWidth(text, width, "", true);
}

/** Renders a directory row of a tree sidebar: fold marker, indented name with a trailing slash, highlighted when on. */
export function treeDirLine(row: { depth: number; name: string }, folded: boolean, on: boolean, marker: string, width: number, nameStyle: string = C.dim): string {
  const indent = "  ".repeat(row.depth);
  const nameW = Math.max(4, width - 4 - indent.length);
  const style = on ? `${C.text}${BOLD}` : nameStyle;
  const line = `${marker}${indent}${C.dim}${folded ? "▸" : "▾"} ${style}${middleTruncate(`${row.name}/`, nameW)}`;
  return (on ? C.selBg : "") + fit(line, width) + RESET;
}

export function tailPath(path: string, width: number): string {
  if (visibleWidth(path) <= width) return path;
  return "…" + path.slice(path.length - Math.max(1, width - 1));
}

function inTreeOrder(packet: Packet): Packet {
  const files = treeOrder(packet.files.map((f) => f.path)).map((i) => packet.files[i] as PacketFile);
  return { ...packet, files };
}

function num(n: number | null): string {
  return n === null ? "     " : String(n).padStart(5);
}

export class ChangesView implements Component {
  private opts: ChangesOptions;
  private packet: Packet;
  private fileChunks: number[][] = [];
  private tree: TreeRow[] = [];
  private fingerprints: string[] = [];
  private chunkFile: number[] = [];
  private folds: FoldState;
  private comments: CommentState;
  private item: Item | null = null;
  private anchor: number | null = null;
  private notice: { text: string; error: boolean } | null = null;
  private wrapW = 0;
  private rows: Row[] = [];
  private rowOfStop: number[] = [];
  private stops: Stop[] = [];
  private cursor = 0;
  private offset = 0;
  private pin = 0;
  private sidebarOffset = 0;
  private sidebar = true;
  private focus = false;
  private openChunk: number | null = null;
  private sideFocus = false;
  private sideMode: "files" | "comments" = "files";
  private commitsPane = false;
  private paneFocus = false;
  private paneOffset = 0;
  private commitList: Commit[] = [];
  private commitCursor = 0;
  private narrowed: {
    sha: string;
    title: string;
    packet: Packet;
    highlights?: Highlights;
    folds: FoldState;
    comments: CommentState;
  } | null = null;
  private readonly pane: CommentsPane;
  private sideKey = "f:0";
  private readonly collapsed = new Set<string>();
  private lastHeight = 20;

  constructor(opts: ChangesOptions) {
    this.opts = opts;
    this.packet = inTreeOrder(opts.packet);
    this.folds = opts.folds;
    this.comments = opts.comments;
    this.index();
    this.rebuild();
    this.pane = new CommentsPane(opts.drafts, "changes");
    opts.drafts.register("changes", {
      entries: () =>
        this.commentEntries().map((e) => ({
          tab: "changes" as const,
          id: e.comment.id,
          title: e.comment.path,
          where: this.entryLabel(e),
          text: e.comment.text,
          outdated: e.chunk === null,
        })),
      edit: (id) => {
        const e = this.commentEntries().find((x) => x.comment.id === id);
        if (e !== undefined) this.edit(e);
      },
      remove: (ids) => this.setComments(this.comments.comments.filter((c) => !ids.includes(c.id))),
      round: () => this.commentEntries().map((e) => ({ id: e.comment.id, comment: this.roundComment(e) })),
    });
  }

  invalidate(): void {}

  private index(): void {
    const fileIndex = new Map(this.packet.files.map((f, i) => [f.id, i]));
    this.fileChunks = this.packet.files.map(() => []);
    this.tree = buildTree(this.packet.files.map((f) => f.path));
    this.chunkFile = this.packet.chunks.map((c) => fileIndex.get(c.file_id) ?? 0);
    this.fingerprints = this.packet.chunks.map((c, i) => {
      const fi = fileIndex.get(c.file_id) ?? 0;
      this.fileChunks[fi]?.push(i);
      return chunkFingerprint(this.packet.files[fi]?.path ?? "", c.patch);
    });
  }

  /** Shows a newer state of the range, keeping drafts, folds and the cursor's file and chunk where they still exist. */
  update(next: ChangesUpdate): void {
    if (this.narrowed !== null) this.showAll();
    const same = next.packet.head_sha === this.packet.head_sha && next.packet.base_sha === this.packet.base_sha;
    this.opts = { ...this.opts, ...next };
    this.swap(next.packet, next.comments, next.folds);
    const range = `${next.packet.base_sha.slice(0, 7)}..${next.packet.head_sha.slice(0, 7)}`;
    this.notice = { text: same ? `already up to date at ${range}` : `refreshed to ${range}`, error: false };
  }

  private swap(packet: Packet, comments?: CommentState, folds?: FoldState): void {
    const at = this.current();
    const path = this.packet.files[at.file]?.path;
    const fingerprint = at.chunk === null ? undefined : this.fingerprints[at.chunk];
    this.packet = inTreeOrder(packet);
    if (comments !== undefined) this.comments = comments;
    if (folds !== undefined) this.folds = folds;
    this.index();
    this.item = null;
    this.anchor = null;
    this.stops = [];
    this.cursor = 0;
    this.rebuild();
    const chunk = fingerprint === undefined ? -1 : this.fingerprints.indexOf(fingerprint);
    const stop = chunk !== -1
      ? this.stops.findIndex((s) => s.chunk === chunk)
      : this.stops.findIndex((s) => this.packet.files[s.file]?.path === path);
    this.cursor = Math.max(0, stop);
    this.refold();
    this.syncSideCursor();
    this.reveal();
  }

  private showCommit(sha: string): void {
    const load = this.opts.onCommit;
    if (load === undefined) return;
    let next: { packet: Packet; highlights?: Highlights };
    try {
      next = load(sha);
    } catch (e) {
      this.notice = { text: `commit ${sha.slice(0, 7)}: ${e instanceof Error ? e.message : String(e)}`, error: true };
      return;
    }
    const full = this.narrowed ?? {
      sha: "",
      title: this.opts.title,
      packet: this.packet,
      highlights: this.opts.highlights,
      folds: this.folds,
      comments: this.comments,
    };
    const c = this.commitList.find((x) => x.sha === sha);
    this.narrowed = { ...full, sha };
    this.opts = { ...this.opts, highlights: next.highlights, title: `commit ${sha.slice(0, 7)}  ${c?.subject ?? next.packet.briefing.title}` };
    this.swap(next.packet, { ...this.comments, comments: [] }, { ...this.folds, files: [], chunks: [] });
  }

  private showAll(): void {
    const full = this.narrowed;
    if (full === null) return;
    this.narrowed = null;
    this.opts = { ...this.opts, highlights: full.highlights, title: full.title };
    this.swap(full.packet, full.comments, full.folds);
  }

  /** Shows a transient message in the key bar, e.g. the progress or failure of a refresh. */
  setNotice(text: string, error = false): void {
    this.notice = { text, error };
  }

  private file(i: number): PacketFile {
    return this.packet.files[i] as PacketFile;
  }

  private chunk(i: number): PacketChunk {
    return this.packet.chunks[i] as PacketChunk;
  }

  private fileFolded(i: number): boolean {
    return this.folds.files.includes(this.file(i).path);
  }

  private chunkFolded(i: number): boolean {
    if (this.focus) return i !== this.openChunk;
    return this.folds.chunks.includes(this.fingerprints[i] ?? "");
  }

  private fileOf(row: Row | undefined): number | null {
    if (row === undefined) return null;
    if ("file" in row) return row.file;
    if ("chunk" in row) return this.chunkFile[row.chunk] ?? null;
    return null;
  }

  private stickyFile(): number | null {
    const top = this.rows[this.offset];
    if (top === undefined || top.kind === "file") return null;
    return this.fileOf(top);
  }

  private refold(): void {
    if (this.focus) this.rebuild();
  }

  private toggleFocus(): void {
    this.focus = !this.focus;
    this.notice = { text: this.focus ? "focus on" : "focus off", error: false };
    this.rebuild();
    if (this.focus) this.chunkToTop();
    else {
      this.pin = 0;
      this.reveal();
    }
  }

  private current(): Stop {
    return this.stops[this.cursor] ?? { file: 0, chunk: null };
  }

  private rebuild(): void {
    const prev = this.stops[this.cursor];
    this.openChunk = prev?.chunk ?? null;
    this.rows = [];
    this.stops = [];
    this.rowOfStop = [];
    this.packet.files.forEach((f, fi) => {
      if (fi > 0) this.rows.push({ kind: "blank" });
      const fileRow = this.rows.length;
      this.rows.push({ kind: "file", file: fi });
      const chunks = this.fileChunks[fi] ?? [];
      if (this.fileFolded(fi) || chunks.length === 0) {
        this.stops.push({ file: fi, chunk: null });
        this.rowOfStop.push(fileRow);
        if (!this.fileFolded(fi)) {
          const why = f.binary ? "binary file" : f.status === "renamed" ? "renamed without changes" : "no content changes";
          this.rows.push({ kind: "note", file: fi, text: why });
        }
        return;
      }
      for (const ci of chunks) {
        this.stops.push({ file: fi, chunk: ci });
        this.rowOfStop.push(this.rows.length);
        this.pushChunk(ci);
      }
    });
    if (prev !== undefined) {
      const same = this.stops.findIndex((s) => s.file === prev.file && s.chunk === prev.chunk);
      const sameFile = this.stops.findIndex((s) => s.file === prev.file);
      this.cursor = same !== -1 ? same : sameFile !== -1 ? sameFile : 0;
    }
    if (this.item !== null && this.rowOf(this.item) === -1) {
      this.item = this.firstItem(this.item.chunk);
      this.anchor = null;
    }
  }

  private chunkComments(ci: number): DraftComment[] {
    const fp = this.fingerprints[ci];
    return this.comments.comments.filter((c) => c.chunk === fp);
  }

  private lineNumbers(ci: number): LineNumbers[] {
    const c = this.chunk(ci);
    let oldNo = c.old_start;
    let newNo = c.new_start;
    return c.patch
      .split("\n")
      .slice(1)
      .map((raw) => {
        const sign = raw.slice(0, 1);
        if (sign === "+") return { oldNo: null, newNo, pos: newNo++ };
        if (sign === "-") return { oldNo: oldNo++, newNo: null, pos: newNo };
        if (sign === "\\") return { oldNo: null, newNo: null, pos: newNo };
        return { oldNo: oldNo++, newNo, pos: newNo++ };
      });
  }

  private lineLabel(ci: number, from: number, to: number): string {
    const nums = this.lineNumbers(ci);
    const at = (i: number): string => {
      const n = nums[i];
      if (n === undefined) return "?";
      return n.newNo !== null ? String(n.newNo) : `-${n.oldNo ?? "?"}`;
    };
    return from === to ? `line ${at(from)}` : `lines ${at(from)} to ${at(to)}`;
  }

  private commentLabel(ci: number, c: DraftComment): string {
    return c.from === null || c.to === null ? "whole chunk" : this.lineLabel(ci, c.from, c.to);
  }

  private pushComment(ci: number, c: DraftComment): void {
    this.rows.push({ kind: "comment", chunk: ci, id: c.id, head: true, text: this.commentLabel(ci, c) });
    const width = Math.max(20, (this.wrapW > 0 ? this.wrapW : 100) - GUTTER - 4);
    for (const line of wrapTextWithAnsi(c.text, width)) {
      this.rows.push({ kind: "comment", chunk: ci, id: c.id, head: false, text: line });
    }
  }

  private pushChunk(ci: number): void {
    const c = this.chunk(ci);
    const body = c.patch.split("\n").slice(1);
    const comments = this.chunkComments(ci);
    if (this.chunkFolded(ci)) {
      this.rows.push({ kind: "folded", chunk: ci, lines: body.length, comments: comments.length });
      return;
    }
    this.rows.push({ kind: "hunk", chunk: ci });
    for (const cm of comments) if (cm.from === null) this.pushComment(ci, cm);
    const nums = this.lineNumbers(ci);
    body.forEach((raw, index) => {
      const first = raw.slice(0, 1);
      const sign = first === "+" || first === "-" || first === "\\" ? first : " ";
      const text = sign === "\\" ? raw : untab(raw.slice(1));
      const n = nums[index] ?? { oldNo: null, newNo: null, pos: c.new_start };
      this.rows.push({ kind: "line", chunk: ci, index, sign, ...n, text });
      for (const cm of comments) if (cm.from !== null && cm.to === index) this.pushComment(ci, cm);
    });
  }

  private stopEndRow(i: number): number {
    const next = this.rowOfStop[i + 1];
    return (next ?? this.rows.length) - 1;
  }

  private reveal(): void {
    const start = this.rowOfStop[this.cursor] ?? 0;
    const end = this.stopEndRow(this.cursor);
    const h = this.lastHeight;
    if (start > this.offset && end < this.offset + h) return;
    if (start > this.offset && start < this.offset + h && end - start >= h) return;
    const before = this.rows[start - 1]?.kind === "file" ? 2 : 1;
    const top = Math.max(0, start - before);
    if (top < this.offset) this.offset = top;
    else this.offset = Math.min(top, end - h + 1);
  }

  private endOffset(): number {
    return Math.max(0, this.rows.length - this.lastHeight);
  }

  private scroll(delta: number): void {
    this.offset = Math.min(Math.max(this.endOffset(), this.pin), Math.max(0, this.offset + delta));
    if (this.offset <= this.endOffset()) this.pin = 0;
  }

  private chunkToTop(): void {
    const start = this.rowOfStop[this.cursor];
    if (start === undefined) return;
    const top = Math.max(0, start - 1);
    this.pin = top;
    this.offset = top;
  }

  private moveTo(i: number): void {
    this.pin = 0;
    this.cursor = Math.min(Math.max(i, 0), this.stops.length - 1);
    this.refold();
    if (this.focus) this.chunkToTop();
    else this.reveal();
  }

  private moveFile(delta: number): void {
    this.jumpFile(this.current().file + delta);
  }

  private jumpFile(target: number): void {
    const i = this.stops.findIndex((s) => s.file === target);
    if (i === -1) return;
    this.pin = 0;
    this.cursor = i;
    this.refold();
    const start = this.rowOfStop[i] ?? 0;
    this.offset = this.rows[start]?.kind === "file" ? start : Math.max(0, start - 1);
  }

  private toggle(list: string[], key: string): string[] {
    return list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
  }

  private foldChunk(): void {
    const s = this.current();
    if (s.chunk === null) {
      this.foldFile();
      return;
    }
    this.folds = { ...this.folds, chunks: this.toggle(this.folds.chunks, this.fingerprints[s.chunk] ?? "") };
    this.afterFold();
  }

  private foldFile(): void {
    const path = this.file(this.current().file).path;
    this.folds = { ...this.folds, files: this.toggle(this.folds.files, path) };
    this.afterFold();
  }

  private afterFold(): void {
    if (this.narrowed === null) this.opts.onFolds(this.folds);
    this.rebuild();
    this.reveal();
  }

  private itemAt(r: number): Item | null {
    const row = this.rows[r];
    if (row?.kind === "line" && row.sign !== "\\") return { chunk: row.chunk, line: row.index };
    if (row?.kind === "comment" && row.head) return { chunk: row.chunk, comment: row.id };
    return null;
  }

  private rowOf(item: Item): number {
    return this.rows.findIndex((row) =>
      "line" in item
        ? row.kind === "line" && row.chunk === item.chunk && row.index === item.line
        : row.kind === "comment" && row.head && row.id === item.comment,
    );
  }

  private firstItem(ci: number): Item | null {
    const start = this.rows.findIndex((row) => row.kind === "hunk" && row.chunk === ci);
    if (start === -1) return null;
    for (let r = start + 1; r < this.rows.length; r++) {
      const it = this.itemAt(r);
      if (it === null) continue;
      return it.chunk === ci ? it : null;
    }
    return null;
  }

  private itemEndRow(r: number): number {
    const row = this.rows[r];
    if (row?.kind !== "comment") return r;
    let end = r;
    while (this.rows[end + 1]?.kind === "comment" && !(this.rows[end + 1] as { head: boolean }).head) end++;
    return end;
  }

  private setItem(item: Item): void {
    this.item = item;
    const stop = this.stops.findIndex((s) => s.chunk === item.chunk);
    if (stop !== -1) this.cursor = stop;
    this.refold();
    const r = this.rowOf(item);
    if (r === -1) return;
    const top = r - 2;
    const bottom = this.itemEndRow(r) + 2;
    const h = this.lastHeight;
    if (top < this.offset) this.offset = Math.max(0, top);
    else if (bottom >= this.offset + h) this.offset = Math.min(Math.max(0, top), bottom - h + 1);
  }

  private moveItem(delta: number): void {
    if (this.item === null) return;
    const from = this.item;
    for (let r = this.rowOf(from) + delta; r >= 0 && r < this.rows.length; r += delta) {
      const it = this.itemAt(r);
      if (it === null) continue;
      if (this.anchor !== null) {
        if (it.chunk !== from.chunk) return;
        if (!("line" in it)) continue;
      }
      this.setItem(it);
      return;
    }
  }

  private enterLines(): void {
    const s = this.current();
    if (s.chunk === null) {
      this.open();
      return;
    }
    if (this.chunkFolded(s.chunk)) this.foldChunk();
    const first = this.firstItem(s.chunk);
    if (first !== null) this.setItem(first);
  }

  private exitLines(): void {
    this.item = null;
    this.anchor = null;
    this.reveal();
  }

  private commentById(id: string): DraftComment | undefined {
    return this.comments.comments.find((c) => c.id === id);
  }

  private setComments(comments: DraftComment[]): void {
    this.comments = { ...this.comments, comments };
    this.opts.onComments(this.comments);
    this.rebuild();
  }

  private composeTitle(ci: number, label: string): string {
    return `${this.file(this.chunkFile[ci] ?? 0).path} · ${label}`;
  }

  private addComment(ci: number, from: number | null, to: number | null): void {
    const fp = this.fingerprints[ci] ?? "";
    const path = this.file(this.chunkFile[ci] ?? 0).path;
    const label = from === null || to === null ? "whole chunk" : this.lineLabel(ci, from, to);
    this.opts.onCompose({ title: this.composeTitle(ci, label), text: "" }, (text) => {
      if (text === null) return;
      const id = randomUUID().slice(0, 8);
      this.anchor = null;
      this.setComments([
        ...this.comments.comments,
        { id, path, chunk: fp, from, to, text, created_at: Math.floor(Date.now() / 1000) },
      ]);
      if (this.item !== null) this.setItem({ chunk: ci, comment: id });
    });
  }

  private commentChunk(): void {
    const s = this.current();
    if (s.chunk !== null) this.addComment(s.chunk, null, null);
  }

  private commentLines(): void {
    const it = this.item;
    if (it === null || !("line" in it)) return;
    const a = this.anchor ?? it.line;
    this.addComment(it.chunk, Math.min(a, it.line), Math.max(a, it.line));
  }

  private location(ci: number, from: number | null, to: number | null): string {
    const file = this.file(this.chunkFile[ci] ?? 0).path;
    const path = isAbsolute(file) ? file : resolve(this.opts.repoPath, file);
    const nums = this.lineNumbers(ci);
    const picked = nums.slice(from ?? 0, (to ?? nums.length - 1) + 1);
    const span = (xs: (number | null)[]): string | null => {
      const ns = xs.filter((n): n is number => n !== null);
      if (ns.length === 0) return null;
      const lo = Math.min(...ns);
      const hi = Math.max(...ns);
      return lo === hi ? `${lo}` : `${lo}-${hi}`;
    };
    const head = span(picked.map((n) => n.newNo));
    if (head !== null) return `${path}:${head}`;
    const base = span(picked.map((n) => n.oldNo));
    return base === null ? path : `${path}:${base} (base)`;
  }

  private copyChunk(): void {
    const ci = this.current().chunk;
    if (ci !== null) this.copy(this.location(ci, null, null));
  }

  private copy(text: string): void {
    try {
      this.opts.onCopy(text);
      this.notice = { text: `copied ${text}`, error: false };
    } catch (e) {
      this.notice = { text: `copy failed: ${e instanceof Error ? e.message : String(e)}`, error: true };
    }
  }

  private copyLines(): void {
    const it = this.item;
    if (it === null) return;
    if (!("line" in it)) {
      this.copy(this.location(it.chunk, null, null));
      return;
    }
    const a = this.anchor ?? it.line;
    this.copy(this.location(it.chunk, Math.min(a, it.line), Math.max(a, it.line)));
  }

  private editComment(): void {
    const it = this.item;
    if (it === null || !("comment" in it)) return;
    const c = this.commentById(it.comment);
    if (c !== undefined) this.edit({ comment: c, chunk: it.chunk });
  }

  private entryLabel(e: CommentEntry): string {
    return e.chunk === null ? "outdated" : this.commentLabel(e.chunk, e.comment);
  }

  private edit(e: CommentEntry): void {
    const c = e.comment;
    this.opts.onCompose({ title: `${c.path} · ${this.entryLabel(e)}`, text: c.text }, (text) => {
      if (text === null) return;
      this.setComments(this.comments.comments.map((x) => (x.id === c.id ? { ...x, text } : x)));
    });
  }

  private commentEntries(): CommentEntry[] {
    const chunkOf = new Map(this.fingerprints.map((fp, i) => [fp, i]));
    const live: CommentEntry[] = [];
    const outdated: CommentEntry[] = [];
    for (const c of this.comments.comments) {
      const chunk = chunkOf.get(c.chunk);
      if (chunk === undefined) outdated.push({ comment: c, chunk: null });
      else live.push({ comment: c, chunk });
    }
    live.sort((a, b) => (a.chunk ?? 0) - (b.chunk ?? 0) || (a.comment.to ?? -1) - (b.comment.to ?? -1));
    outdated.sort((a, b) => a.comment.path.localeCompare(b.comment.path) || a.comment.created_at - b.comment.created_at);
    return [...live, ...outdated];
  }

  private jumpToComment(e: CommentEntry): void {
    const ci = e.chunk;
    if (ci === null) return;
    const path = this.file(this.chunkFile[ci] ?? 0).path;
    const fp = this.fingerprints[ci] ?? "";
    if (this.folds.files.includes(path) || this.folds.chunks.includes(fp)) {
      this.folds = {
        ...this.folds,
        files: this.folds.files.filter((p) => p !== path),
        chunks: this.folds.chunks.filter((f) => f !== fp),
      };
      if (this.narrowed === null) this.opts.onFolds(this.folds);
      this.rebuild();
    }
    this.anchor = null;
    this.setItem({ chunk: ci, comment: e.comment.id });
    this.sideFocus = false;
  }

  private roundComment(e: CommentEntry): DiffRoundComment {
    const c = e.comment;
    const base = { target: "diff" as const, path: c.path, chunk: c.chunk, text: c.text, created_at: c.created_at };
    const ci = e.chunk;
    if (ci === null) {
      const anchor = c.from === null ? "chunk" : "lines";
      return { ...base, outdated: true, anchor, sides: [], old_lines: null, new_lines: null, snippet: null };
    }
    const body = this.chunk(ci).patch.split("\n").slice(1);
    const from = c.from ?? 0;
    const to = c.to ?? body.length - 1;
    const nums = this.lineNumbers(ci).slice(from, to + 1);
    const span = (xs: (number | null)[]): [number, number] | null => {
      const ns = xs.filter((n): n is number => n !== null);
      return ns.length === 0 ? null : [Math.min(...ns), Math.max(...ns)];
    };
    const old_lines = span(nums.map((n) => n.oldNo));
    const new_lines = span(nums.map((n) => n.newNo));
    const sides: ("old" | "new")[] = [];
    if (old_lines !== null) sides.push("old");
    if (new_lines !== null) sides.push("new");
    return {
      ...base,
      outdated: false,
      anchor: c.from === null ? "chunk" : "lines",
      sides,
      old_lines,
      new_lines,
      snippet: body.slice(from, to + 1).join("\n"),
    };
  }

  private showComments(): void {
    this.sidebar = true;
    this.sideFocus = true;
    this.sideMode = "comments";
    const it = this.item;
    this.pane.select(it !== null && "comment" in it ? it.comment : null);
  }

  private loadCommits(): boolean {
    if (this.opts.commits === undefined) return false;
    try {
      this.commitList = this.opts.commits();
    } catch (e) {
      this.notice = { text: `commits: ${e instanceof Error ? e.message : String(e)}`, error: true };
      return false;
    }
    this.commitCursor = this.shownCommit();
    return true;
  }

  /** Opens the commits pane with the diff narrowed to `sha`. */
  openCommit(sha: string): void {
    if (!this.loadCommits()) return;
    this.commitsPane = true;
    const at = this.commitList.findIndex((c) => c.sha === sha);
    if (at < 0) {
      this.notice = { text: `commit ${sha.slice(0, 7)} is not in this range`, error: true };
      return;
    }
    this.showCommit(sha);
    this.commitCursor = at + 1;
  }

  private shownCommit(): number {
    return this.narrowed === null ? 0 : this.commitList.findIndex((c) => c.sha === this.narrowed?.sha) + 1;
  }

  private toggleCommits(): void {
    if (this.commitsPane) {
      this.commitsPane = false;
      this.paneFocus = false;
      return;
    }
    if (this.loadCommits()) this.commitsPane = true;
  }

  private selectCommit(i: number): void {
    const c = this.commitList[i - 1];
    if (c === undefined) this.showAll();
    else this.showCommit(c.sha);
  }

  private stepCommit(delta: number): void {
    if (this.commitList.length === 0 && !this.loadCommits()) return;
    const at = Math.max(0, Math.min(this.commitList.length, this.shownCommit() + delta));
    this.commitCursor = at;
    this.selectCommit(at);
  }

  private handleCommitsInput(data: string): void {
    const n = this.commitList.length + 1;
    switch (data) {
      case "j":
      case "\x1b[B":
        this.commitCursor = Math.min(n - 1, this.commitCursor + 1);
        return;
      case "k":
      case "\x1b[A":
        this.commitCursor = Math.max(0, this.commitCursor - 1);
        return;
      case "g":
        this.commitCursor = 0;
        return;
      case "G":
        this.commitCursor = n - 1;
        return;
      case "\r":
        this.selectCommit(this.commitCursor);
        return;
      case "y": {
        const c = this.commitList[this.commitCursor - 1];
        if (c === undefined) return;
        this.copy(c.sha);
        return;
      }
      case "\t":
        this.paneFocus = false;
        return;
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      default:
        return;
    }
  }

  private showFiles(): void {
    if (this.sideMode !== "files") this.sidebarOffset = 0;
    this.sideMode = "files";
    this.syncSideCursor();
  }

  private deleteComment(): void {
    const it = this.item;
    if (it === null || !("comment" in it)) return;
    const c = this.commentById(it.comment);
    if (c === undefined) return;
    this.setComments(this.comments.comments.filter((x) => x.id !== c.id));
    const back = c.to !== null ? { chunk: it.chunk, line: c.to } : this.firstItem(it.chunk);
    if (back !== null && this.rowOf(back) !== -1) this.setItem(back);
  }

  private openItem(): void {
    const it = this.item;
    if (it === null) return;
    const f = this.file(this.chunkFile[it.chunk] ?? 0);
    const index: number | null = "line" in it ? it.line : (this.commentById(it.comment)?.to ?? null);
    if (index === null) {
      this.open();
      return;
    }
    const n = this.lineNumbers(it.chunk)[index];
    this.opts.onOpen(f, Math.max(1, n?.pos ?? 1));
  }

  private open(): void {
    const s = this.current();
    const f = this.file(s.file);
    if (s.chunk === null) {
      this.opts.onOpen(f, 1);
      return;
    }
    const c = this.chunk(s.chunk);
    let line = c.new_start;
    for (const raw of c.patch.split("\n").slice(1)) {
      if (raw.startsWith("+") || raw.startsWith("-")) break;
      if (raw.startsWith(" ")) line++;
    }
    this.opts.onOpen(f, Math.max(1, line));
  }

  handleEscape(): boolean {
    if (this.paneFocus) {
      this.paneFocus = false;
      return true;
    }
    if (this.sideFocus) {
      this.sideFocus = false;
      return true;
    }
    if (this.item === null) {
      if (this.narrowed === null) return false;
      this.showAll();
      return true;
    }
    if (this.anchor !== null) this.anchor = null;
    else this.exitLines();
    return true;
  }

  private handleLineInput(data: string): void {
    const h = this.lastHeight;
    switch (data) {
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      case "j":
      case "\x1b[B":
        this.moveItem(1);
        return;
      case "k":
      case "\x1b[A":
        this.moveItem(-1);
        return;
      case "V":
      case "v":
        if (this.anchor !== null) this.anchor = null;
        else if (this.item !== null && "line" in this.item) this.anchor = this.item.line;
        return;
      case "c":
        this.commentLines();
        return;
      case "y":
        this.copyLines();
        return;
      case "E":
        this.editComment();
        return;
      case "d":
        this.deleteComment();
        return;
      case "e":
        this.openItem();
        return;
      case "\x04":
      case "\x1b[6~":
      case "J":
        this.offset += Math.floor(h / 2);
        return;
      case "\x15":
      case "\x1b[5~":
      case "K":
        this.offset -= Math.floor(h / 2);
        return;
      default:
        return;
    }
  }

  private visibleTree(): TreeRow[] {
    return visibleRows(this.tree, this.collapsed);
  }

  private syncSideCursor(): void {
    const file = this.current().file;
    for (const dir of dirsOf(this.tree, file)) this.collapsed.delete(dir);
    this.sideKey = `f:${file}`;
  }

  private sideRow(rows: TreeRow[]): number {
    return Math.max(0, rows.findIndex((r) => rowKey(r) === this.sideKey));
  }

  private moveSide(rows: TreeRow[], to: number): void {
    const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
    if (row !== undefined) this.sideKey = rowKey(row);
  }

  private foldSide(rows: TreeRow[]): void {
    const i = this.sideRow(rows);
    const row = rows[i];
    if (row?.kind === "dir" && !this.collapsed.has(row.path)) {
      this.collapsed.add(row.path);
      return;
    }
    const p = parentRow(rows, i);
    if (p >= 0) this.moveSide(rows, p);
  }

  private openSide(rows: TreeRow[], jump: boolean): void {
    const i = this.sideRow(rows);
    const row = rows[i];
    if (row === undefined) return;
    if (row.kind === "dir") {
      if (this.collapsed.has(row.path)) this.collapsed.delete(row.path);
      else this.moveSide(rows, i + 1);
      return;
    }
    if (!jump) return;
    this.jumpFile(row.index);
    this.sideFocus = false;
  }

  private handleFilesInput(data: string): void {
    const rows = this.visibleTree();
    switch (data) {
      case "j":
      case "\x1b[B":
        this.moveSide(rows, this.sideRow(rows) + 1);
        return;
      case "k":
      case "\x1b[A":
        this.moveSide(rows, this.sideRow(rows) - 1);
        return;
      case "g":
        this.moveSide(rows, 0);
        return;
      case "G":
        this.moveSide(rows, rows.length - 1);
        return;
      case "h":
      case "\x1b[D":
        this.foldSide(rows);
        return;
      case "\x1b[C":
        this.openSide(rows, false);
        return;
      case "\r":
      case "l":
        this.openSide(rows, true);
        return;
      case "\t":
        this.sideFocus = false;
        return;
      case "N":
        this.showComments();
        return;
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      default:
        return;
    }
  }

  private handleCommentsInput(data: string): void {
    const action = this.pane.handleInput(data);
    if (action === "handled") return;
    if (action !== null) {
      if ("hint" in action) this.notice = { text: action.hint, error: false };
      const e = "jump" in action ? this.commentEntries().find((x) => x.comment.id === action.jump.id) : undefined;
      if (e !== undefined) this.jumpToComment(e);
      return;
    }
    switch (data) {
      case "N":
        this.showFiles();
        return;
      case "\t":
        this.sideFocus = false;
        return;
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      default:
        return;
    }
  }

  handleInput(data: string): void {
    this.notice = null;
    if (data === "{" || data === "}") {
      this.stepCommit(data === "{" ? 1 : -1);
      return;
    }
    if (data === "C") {
      this.toggleCommits();
      return;
    }
    if (data === "T") {
      this.sidebar = !this.sidebar;
      this.sideFocus = false;
      return;
    }
    if (this.paneFocus) {
      this.handleCommitsInput(data);
      return;
    }
    if (this.sideFocus) {
      if (data === "\t" && this.commitsPane) {
        this.sideFocus = false;
        this.paneFocus = true;
        this.commitCursor = this.shownCommit();
        return;
      }
      if (this.sideMode === "comments") this.handleCommentsInput(data);
      else this.handleFilesInput(data);
      return;
    }
    if (this.narrowed !== null && (data === "c" || data === "E" || data === "d")) {
      this.notice = { text: "comments are read-only in a single-commit view", error: false };
      return;
    }
    if (data === "N") {
      this.showComments();
      return;
    }
    if (data === "p" && this.opts.onChat !== undefined) {
      this.opts.onChat();
      return;
    }
    if ((data === "r" || data === "R") && this.opts.onRefresh !== undefined) {
      this.opts.onRefresh();
      return;
    }
    if (data === "f") {
      this.toggleFocus();
      return;
    }
    if (matchesKey(data, "shift+down")) {
      this.scroll(1);
      return;
    }
    if (matchesKey(data, "shift+up")) {
      this.scroll(-1);
      return;
    }
    if (data === "t") {
      this.chunkToTop();
      return;
    }
    if (this.item !== null) {
      this.handleLineInput(data);
      return;
    }
    const h = this.lastHeight;
    if (matchesKey(data, "ctrl+down")) {
      this.moveFile(1);
      return;
    }
    if (matchesKey(data, "ctrl+up")) {
      this.moveFile(-1);
      return;
    }
    switch (data) {
      case "q":
      case "\x03":
        this.opts.onQuit();
        return;
      case "j":
      case "\x1b[B":
        this.moveTo(this.cursor + 1);
        return;
      case "k":
      case "\x1b[A":
        this.moveTo(this.cursor - 1);
        return;
      case "g":
        this.moveTo(0);
        this.offset = 0;
        return;
      case "G":
        this.moveTo(this.stops.length - 1);
        return;
      case "\x04":
      case "\x1b[6~":
      case "J":
        this.offset += Math.floor(h / 2);
        return;
      case "\x15":
      case "\x1b[5~":
      case "K":
        this.offset -= Math.floor(h / 2);
        return;
      case " ":
      case "z":
        if (!this.focus) this.foldChunk();
        return;
      case "F":
      case "Z":
        this.foldFile();
        return;
      case "\t":
        if (!this.sidebar && this.commitsPane) {
          this.paneFocus = true;
          this.commitCursor = this.shownCommit();
          return;
        }
        this.sidebar = true;
        this.sideFocus = true;
        this.syncSideCursor();
        return;
      case "e":
        this.open();
        return;
      case "\r":
        this.enterLines();
        return;
      case "c":
        this.commentChunk();
        return;
      case "y":
        this.copyChunk();
        return;
      default:
        return;
    }
  }

  private code(row: { chunk: number; sign: string; oldNo: number | null; newNo: number | null; text: string }): string {
    const path = this.file(this.chunkFile[row.chunk] ?? 0).path;
    const h = this.opts.highlights?.get(path);
    const lines = row.sign === "-" ? h?.old : h?.new;
    const n = row.sign === "-" ? row.oldNo : row.newNo;
    const line = n === null ? undefined : lines?.[n - 1];
    return line === undefined ? row.text : line.replaceAll("\x1b[39m", C.text);
  }

  private renderRow(row: Row, w: number): string {
    const activeChunk = this.current().chunk;
    const plain = this.renderActive(row, w, activeChunk);
    if (this.focus && row.kind === "folded") return faint(plain);
    return plain;
  }

  private renderActive(row: Row, w: number, activeChunk: number | null): string {
    const cur = this.current();
    const mark = (on: boolean): string => (on ? `${C.accent}▎${RESET}` : " ");
    switch (row.kind) {
      case "blank":
        return "";
      case "file": {
        const f = this.file(row.file);
        const on = cur.file === row.file && cur.chunk === null;
        const arrow = this.fileFolded(row.file) ? "▸" : "▾";
        const name = f.status === "renamed" && f.old_path !== null ? `${f.old_path} → ${f.path}` : f.path;
        const counts = f.binary ? "" : `${C.add}+${f.additions} ${C.del}-${f.deletions}`;
        const left = `${C.dim}${arrow} ${statusLetter(f)} ${C.text}${BOLD}${name}${RESET}${C.fileBg}  ${counts}`;
        return mark(on) + C.fileBg + fit(` ${left}`, w - 1) + RESET;
      }
      case "hunk": {
        const c = this.chunk(row.chunk);
        const on = row.chunk === activeChunk;
        const label = c.section !== "" ? c.section.trim() : "";
        const text = `${C.faint}  ⋯ ${C.dim}line ${c.new_start}${label !== "" ? `  ${C.text}${label}` : ""}`;
        return mark(on) + C.hunkBg + fit(text, w - 1) + RESET;
      }
      case "folded": {
        const c = this.chunk(row.chunk);
        const on = row.chunk === activeChunk;
        const label = c.section !== "" ? `  ${c.section.trim()}` : "";
        const notes = row.comments > 0 ? `  ${C.mod}${row.comments} comment${row.comments === 1 ? "" : "s"}` : "";
        const text = `${C.dim}  ▸ line ${c.new_start}${label}  ${C.faint}(${row.lines} lines folded)${notes}`;
        return mark(on) + C.hunkBg + fit(text, w - 1) + RESET;
      }
      case "note":
        return ` ${C.faint}${fit(`   ${row.text}`, w - 1)}${RESET}`;
      case "line": {
        const on = row.chunk === activeChunk;
        if (row.sign === "\\") return mark(on) + C.faint + fit(`            ${row.text}`, w - 1) + RESET;
        const nums = `${num(row.oldNo)} ${num(row.newNo)} `;
        const sel = this.lineSelection(row);
        const lead = sel === "cursor" ? `${C.accent}▶${RESET}` : mark(on);
        const gutterBg = sel === "cursor" ? C.curBg : sel === "range" ? C.selBg : null;
        const code = `${C.text}${this.code(row)}`;
        if (row.sign === "+") {
          return lead + (gutterBg ?? C.addNumBg) + C.add + nums + C.addBg + fit(`+ ${code}`, w - 1 - GUTTER) + RESET;
        }
        if (row.sign === "-") {
          return lead + (gutterBg ?? C.delNumBg) + C.del + nums + C.delBg + fit(`- ${code}`, w - 1 - GUTTER) + RESET;
        }
        return lead + (gutterBg ?? "") + C.faint + nums + RESET + fit(`  ${code}`, w - 1 - GUTTER) + RESET;
      }
      case "comment": {
        const on = this.item !== null && "comment" in this.item && this.item.comment === row.id;
        const lead = on && row.head ? `${C.accent}▶${RESET}` : mark(row.chunk === activeChunk);
        const bar = `${on ? C.accent : C.mod}┃ `;
        const body = row.head ? `${C.mod}${BOLD}comment${RESET}${C.noteBg}  ${C.dim}${row.text}` : `${C.text}${row.text}`;
        return lead + " ".repeat(GUTTER - 2) + C.noteBg + fit(`${bar}${body}`, w - 1 - (GUTTER - 2)) + RESET;
      }
    }
  }

  private draftSummary(): string {
    const all = this.comments.comments;
    const walk = this.opts.drafts.entries("walkthrough").length;
    if (all.length === 0 && walk === 0) return "";
    const known = new Set(this.fingerprints);
    const detached = all.filter((c) => !known.has(c.chunk)).length;
    const extra = detached > 0 ? ` (${detached} on outdated code)` : "";
    const total = all.length + walk;
    return `   ${C.mod}${total} draft comment${total === 1 ? "" : "s"}${extra}${C.dim} (C list)`;
  }

  private lineSelection(row: LineRow): "cursor" | "range" | null {
    const it = this.item;
    if (it === null || !("line" in it) || it.chunk !== row.chunk) return null;
    if (it.line === row.index) return "cursor";
    if (this.anchor === null) return null;
    const lo = Math.min(this.anchor, it.line);
    const hi = Math.max(this.anchor, it.line);
    return row.index >= lo && row.index <= hi ? "range" : null;
  }

  private renderCommentsSidebar(height: number, w: number): string[] {
    return this.pane.render(height, w, this.sideFocus);
  }

  private renderSidebar(height: number, w: number): string[] {
    if (this.sideMode === "comments") return this.renderCommentsSidebar(height, w);
    const files = this.packet.files;
    const out: string[] = [];
    const label = this.sideFocus ? C.accent : C.text;
    out.push(C.barBg + fit(` ${label}${BOLD}Files${RESET}${C.barBg} ${C.dim}${files.length}`, w) + RESET);
    const listH = height - 1;
    const rows = this.visibleTree();
    const curRow = this.sideFocus ? this.sideRow(rows) : this.currentFileRow(rows);
    let top = curRow;
    if (rows[curRow]?.kind === "file") while (top > 0 && rows[top - 1]?.kind === "dir") top--;
    if (top < this.sidebarOffset) this.sidebarOffset = top;
    if (curRow >= this.sidebarOffset + listH) this.sidebarOffset = curRow - listH + 1;
    for (let r = this.sidebarOffset; r < rows.length && out.length < height; r++) {
      const row = rows[r] as TreeRow;
      const indent = "  ".repeat(row.depth);
      const on = r === curRow;
      const base = on ? C.selBg : "";
      const marker = on ? `${C.accent}▎` : " ";
      if (row.kind === "dir") {
        out.push(treeDirLine(row, this.collapsed.has(row.path), on, marker, w));
        continue;
      }
      const f = files[row.index] as PacketFile;
      const counts = f.binary ? "bin" : `+${f.additions} -${f.deletions}`;
      const nameW = Math.max(4, w - 6 - indent.length - counts.length);
      const name = middleTruncate(row.name, nameW);
      const pad = " ".repeat(Math.max(1, w - 5 - indent.length - visibleWidth(name) - counts.length));
      const pathStyle = on ? `${C.text}${BOLD}` : this.fileFolded(row.index) ? C.faint : C.text;
      const line = `${marker}${indent}${statusLetter(f)} ${pathStyle}${name}${RESET}${base}${pad}${C.dim}${counts}`;
      out.push(base + fit(line, w) + RESET);
    }
    while (out.length < height) out.push(" ".repeat(w));
    return out;
  }

  private currentFileRow(rows: TreeRow[]): number {
    const file = this.current().file;
    const at = rows.findIndex((r) => r.kind === "file" && r.index === file);
    if (at >= 0) return at;
    const dirs = new Set(dirsOf(this.tree, file));
    let best = 0;
    rows.forEach((r, i) => {
      if (r.kind === "dir" && dirs.has(r.path)) best = i;
    });
    return best;
  }

  private renderCommitsPane(height: number, w: number): string[] {
    const out: string[] = [];
    const label = this.paneFocus ? C.accent : C.text;
    out.push(C.barBg + fit(` ${label}${BOLD}Commits${RESET}${C.barBg} ${C.dim}${this.commitList.length}`, w) + RESET);
    const listH = height - 1;
    const shown = this.shownCommit();
    const cur = this.paneFocus ? this.commitCursor : shown;
    if (cur < this.paneOffset) this.paneOffset = cur;
    if (cur >= this.paneOffset + listH) this.paneOffset = cur - listH + 1;
    const authorW = commitAuthorWidth(this.commitList);
    for (let r = this.paneOffset; r <= this.commitList.length && out.length < height; r++) {
      const on = r === cur;
      const base = on ? C.selBg : "";
      const marker = on ? `${C.accent}▎` : " ";
      const mark = r === shown ? `${C.accent}● ` : "  ";
      const text = on ? `${C.text}${BOLD}` : C.text;
      const c = this.commitList[r - 1];
      if (c === undefined) {
        out.push(base + fit(`${marker}${mark}${text}all commits`, w) + RESET);
        continue;
      }
      const line = `${marker}${mark}${commitCells(c, authorW, text)}`;
      out.push(base + fit(line, w) + RESET);
    }
    while (out.length < height) out.push(" ".repeat(w));
    return out;
  }

  render(width: number): string[] {
    const total = Math.max(8, process.stdout.rows ?? 40);
    const paneH = this.commitsPane ? Math.max(8, Math.floor((total - 3) / 4)) : 0;
    const bodyH = total - 3 - paneH;
    this.lastHeight = bodyH;
    const p = this.packet;
    const adds = p.files.reduce((n, f) => n + f.additions, 0);
    const dels = p.files.reduce((n, f) => n + f.deletions, 0);

    const out: string[] = [];
    out.push(C.titleBg + fit(` ${C.text}${BOLD}${this.opts.title}`, width) + RESET);
    const warn = this.opts.headMatches ? "" : `   ${C.mod}worktree HEAD differs from reviewed head`;
    const meta = ` ${C.dim}${this.opts.subtitle}   ${C.text}${p.files.length} files  ${C.add}+${adds} ${C.del}-${dels}${this.draftSummary()}${warn}`;
    out.push(C.barBg + fit(meta, width) + RESET);

    const sideW = this.sidebar ? Math.min(Math.min(48, Math.max(36, Math.floor(width * 0.28))), Math.max(0, width - 21)) : 0;
    const diffW = sideW > 0 ? width - sideW - 1 : width;
    if (diffW !== this.wrapW) {
      this.wrapW = diffW;
      this.rebuild();
    }
    this.offset = Math.max(0, Math.min(this.offset, Math.max(this.rows.length - bodyH, this.pin)));
    const side = sideW > 0 ? this.renderSidebar(bodyH, sideW) : [];
    const sticky = this.stickyFile();
    for (let r = 0; r < bodyH; r++) {
      const row: Row | undefined = r === 0 && sticky !== null ? { kind: "file", file: sticky } : this.rows[this.offset + r];
      const diff = row === undefined ? "" : this.renderRow(row, diffW);
      const diffCell = fit(diff, diffW);
      out.push(sideW > 0 ? `${diffCell}${C.faint}│${RESET}${side[r] ?? ""}` : diffCell);
    }

    if (paneH > 0) out.push(...this.renderCommitsPane(paneH, width));

    const cur = this.current();
    const pos = `file ${cur.file + 1}/${p.files.length}  stop ${this.cursor + 1}/${this.stops.length} `;
    const k = (key: string, what: string): string => `${C.text}${key}${C.dim} ${what}  `;
    const keys = this.paneFocus
      ? ` ${k("j/k", "commit")}${k("enter", "show")}${k("y", "copy hash")}${k("{/}", "next/prev")}${k("C", "hide")}${k("tab/esc", "back to diff")}`
      : this.sideFocus && this.sideMode === "comments"
      ? ` ${k("j/k", "comment")}${k("enter", "jump")}${k("E/d", "edit/delete")}${k("S", "submit all")}${k("N", "files")}${k("tab/esc", "back to diff")}`
      : this.sideFocus
      ? ` ${C.text}j/k${C.dim} move  ${C.text}←/→${C.dim} fold/unfold  ${C.text}enter${C.dim} jump  ${C.text}N${C.dim} comments  ${C.text}C${C.dim} commits  ${C.text}tab/esc${C.dim} back to diff`
      : this.item !== null
      ? ` ${k("j/k", "line")}${k("V", this.anchor === null ? "range" : "end range")}${k("c", "comment")}${k("y", "copy loc")}${k("E/d", "edit/delete")}${k("e", "open")}${k("esc", this.anchor === null ? "chunks" : "clear range")}`
      : ` ${C.text}j/k${C.dim} chunk  ${C.text}enter${C.dim} lines  ${C.text}c${C.dim} comment  ${C.text}y${C.dim} copy loc  ${C.text}N${C.dim} comments  ${C.text}^↑/^↓${C.dim} file  ${C.text}space${C.dim} fold  ${C.text}f${C.dim} ${this.focus ? "unfocus" : "focus"}  ${C.text}F${C.dim} fold file  ${this.opts.onRefresh === undefined ? "" : `${C.text}r${C.dim} refresh  `}${this.opts.onChat === undefined ? "" : `${C.text}p${C.dim} pi  `}${C.text}t${C.dim} top  ${C.text}⇧↑/⇧↓${C.dim} scroll  ${C.text}tab${C.dim} files  ${C.text}T${C.dim} hide  ${C.text}e${C.dim} open  ${C.text}q${C.dim} ${this.opts.quitLabel ?? "quit"}`;
    const left = this.notice === null
      ? keys
      : truncateToWidth(` ${this.notice.error ? C.del : C.add}${this.notice.text}`, Math.max(1, width - pos.length - 2), "…");
    const gap = Math.max(1, width - visibleWidth(left) - pos.length);
    out.push(C.barBg + fit(`${left}${C.barBg}${" ".repeat(gap)}${C.dim}${pos}`, width) + RESET);
    return out;
  }
}

export function commitAuthorWidth(commits: readonly Commit[]): number {
  return Math.min(20, Math.max(6, ...commits.map((c) => visibleWidth(c.author))));
}

/** One commit as list cells: sha (marked when unpushed), time, author, subject. */
export function commitCells(c: Commit, authorW: number, subjectStyle: string): string {
  const sha = `${c.unpushed ? C.mod : C.dim}${c.sha.slice(0, 7)}`;
  const author = truncateToWidth(c.author, authorW, "…");
  const authorPad = " ".repeat(authorW - visibleWidth(author));
  return `${sha}  ${C.dim}${commitDate(c.time)}  ${author}${authorPad}  ${subjectStyle}${c.subject}`;
}

function rowKey(row: TreeRow): string {
  return row.kind === "dir" ? `d:${row.path}` : `f:${row.index}`;
}
