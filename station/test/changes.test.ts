import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { C, ChangesView, type ComposeRequest } from "../src/changes.js";
import { Drafts } from "../src/drafts.js";
import { highlightFile, type Highlights } from "../src/highlight.js";
import { buildPacketFromDiff } from "../src/gen.js";
import { type DiffRoundComment, reviewContext, type RoundComment, slugify } from "../src/round.js";
import {
  type CommentState,
  emptyComments,
  emptyFolds,
  type FoldState,
  parseComments,
  parseFolds,
} from "../src/state.js";

const diff = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@ function foo()",
  " context",
  "-old",
  "+new",
  "+added",
  "@@ -20,2 +21,2 @@ function bar()",
  " ctx",
  "-x",
  "+y",
  "diff --git a/b.txt b/b.txt",
  "index 1111111..2222222 100644",
  "--- a/b.txt",
  "+++ b/b.txt",
  "@@ -1 +1 @@",
  "-b",
  "+c",
].join("\n");

interface Harness {
  v: ChangesView;
  saved: FoldState[];
  opened: [string, number][];
  comments: CommentState[];
  composed: ComposeRequest[];
  reply: { text: string | null };
  submitted: RoundComment[][];
  submitOk: { ok: boolean };
  copied: string[];
  hub: Drafts;
}

function view(initial: CommentState = emptyComments(), source: { diff?: string; highlights?: Highlights } = {}): Harness {
  const packet = buildPacketFromDiff(source.diff ?? diff, {
    repoPath: "/tmp/r",
    branch: "b",
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
    subject: "s",
    now: 0,
  });
  const saved: FoldState[] = [];
  const opened: [string, number][] = [];
  const comments: CommentState[] = [];
  const composed: ComposeRequest[] = [];
  const reply = { text: "looks odd" as string | null };
  const submitted: RoundComment[][] = [];
  const submitOk = { ok: true };
  const copied: string[] = [];
  const hub = new Drafts((rc, done) => {
    submitted.push(rc);
    done(submitOk.ok);
  });
  const v = new ChangesView({
    title: "t",
    subtitle: "sub",
    packet,
    folds: emptyFolds(),
    comments: initial,
    headMatches: true,
    onQuit: () => {},
    onFolds: (f) => saved.push(f),
    onComments: (c) => comments.push(c),
    onCompose: (req, done) => {
      composed.push(req);
      done(reply.text);
    },
    onOpen: (f, line) => opened.push([f.path, line]),
    drafts: hub,
    onCopy: (text) => copied.push(text),
    highlights: source.highlights,
    repoPath: "/tmp/r",
  });
  return { v, saved, opened, comments, composed, reply, submitted, submitOk, copied, hub };
}

function screen(v: ChangesView): string {
  return v.render(100).map(stripTerminalSequences).join("\n");
}

function keys(v: ChangesView, ...input: string[]): void {
  for (const k of input) v.handleInput(k);
}

test("render fills the terminal at exact width", () => {
  const { v } = view();
  const lines = v.render(100);
  assert.equal(lines.length, Math.max(8, process.stdout.rows ?? 40));
  for (const l of lines) assert.ok(visibleWidth(l) <= 100);
  const text = lines.map(stripTerminalSequences).join("\n");
  assert.match(text, /src\/a\.ts/);
  assert.match(text, /function bar\(\)/);
});

test("the sidebar stays visible at narrow widths and shrinks to leave the diff room", () => {
  const { v } = view();
  for (const [width, sideWidth] of [[70, 36], [50, 29], [40, 19]] as const) {
    const body = v.render(width).map(stripTerminalSequences).slice(2, -1);
    const divider = width - sideWidth - 1;
    for (const l of body) {
      assert.equal(l[divider], "│", l);
      assert.equal(visibleWidth(l), width);
    }
  }
});

test("the diff starts at the left edge with the file list on the right", () => {
  const { v } = view();
  for (const [width, sideWidth] of [[100, 36], [80, 36], [180, 48], [100, 36]] as const) {
    const body = v.render(width).map(stripTerminalSequences).slice(2, -1);
    const divider = width - sideWidth - 1;
    for (const l of body) {
      assert.equal(l[divider], "│", l);
      assert.equal(visibleWidth(l), width);
    }
    assert.ok(body.some((l) => l.slice(0, divider).includes("function foo()")));
    assert.ok(body.some((l) => l.slice(divider + 1).includes("b.txt")));
    assert.ok(body.every((l) => !l.slice(0, divider).includes("│")));
  }
  v.handleInput("T");
  assert.ok(v.render(100).map(stripTerminalSequences).slice(2, -1).every((l) => !l.includes("│")));
});

test("fold chunk persists and hides its lines", () => {
  const { v, saved } = view();
  v.handleInput(" ");
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.chunks.length, 1);
  const text = v.render(100).map(stripTerminalSequences).join("\n");
  assert.match(text, /lines folded/);
  assert.doesNotMatch(text, /\+ added/);
});

test("y copies the chunk, line or range location", () => {
  const { v, copied } = view();
  keys(v, "y");
  assert.match(screen(v), /copied \/tmp\/r\/src\/a\.ts:1-3/);
  keys(v, "j", "k");
  assert.doesNotMatch(screen(v), /copied/);
  copied.length = 0;
  keys(v, "y", "\r", "y", "j", "y", "V", "j", "y", "j", "y");
  assert.deepEqual(copied, ["/tmp/r/src/a.ts:1-3", "/tmp/r/src/a.ts:1", "/tmp/r/src/a.ts:2 (base)", "/tmp/r/src/a.ts:2", "/tmp/r/src/a.ts:2-3"]);
});

test("open jumps to first changed line of the chunk", () => {
  const { v, opened } = view();
  v.handleInput("o");
  assert.deepEqual(opened, []);
  v.handleInput("e");
  v.handleInput("j");
  v.handleInput("e");
  v.handleInput("\x1b[1;5B");
  v.handleInput("e");
  assert.deepEqual(opened, [
    ["src/a.ts", 2],
    ["src/a.ts", 22],
    ["b.txt", 1],
  ]);
});

test("comment on a single line in line mode", () => {
  const { v, comments, composed } = view();
  keys(v, "\r", "j", "j", "c");
  assert.equal(composed[0]?.title, "src/a.ts · line 2");
  const c = comments.at(-1)?.comments[0];
  assert.equal(c?.path, "src/a.ts");
  assert.equal(c?.from, 2);
  assert.equal(c?.to, 2);
  assert.equal(c?.text, "looks odd");
  const text = screen(v);
  assert.match(text, /┃ comment  line 2/);
  assert.match(text, /┃ looks odd/);
});

test("range comment stays within one chunk", () => {
  const { v, comments, composed } = view();
  keys(v, "\r", "V", "j", "j", "j", "j", "j", "c");
  assert.equal(composed[0]?.title, "src/a.ts · lines 1 to 3");
  const c = comments.at(-1)?.comments[0];
  assert.deepEqual([c?.from, c?.to], [0, 3]);
});

test("line cursor crosses into the next chunk without a range", () => {
  const { v, opened } = view();
  keys(v, "\r", "j", "j", "j", "j", "o");
  assert.deepEqual(opened, []);
  keys(v, "e");
  assert.deepEqual(opened, [["src/a.ts", 21]]);
});

test("chunk comment from chunk mode", () => {
  const { v, comments } = view();
  keys(v, "c");
  const c = comments.at(-1)?.comments[0];
  assert.equal(c?.from, null);
  assert.match(screen(v), /comment  whole chunk/);
});

test("cancelled compose adds nothing", () => {
  const { v, comments, reply } = view();
  reply.text = null;
  keys(v, "\r", "c");
  assert.equal(comments.length, 0);
});

test("escape clears the range, then leaves line mode", () => {
  const { v } = view();
  assert.equal(v.handleEscape(), false);
  keys(v, "\r", "V");
  assert.match(screen(v), /end range/);
  assert.equal(v.handleEscape(), true);
  assert.match(screen(v), /E\/d edit\/delete  e open/);
  assert.equal(v.handleEscape(), true);
  assert.match(screen(v), /enter lines/);
  assert.equal(v.handleEscape(), false);
});

test("edit and delete a comment under the cursor", () => {
  const { v, comments, reply, opened, composed } = view();
  keys(v, "\r", "c");
  assert.equal(comments.at(-1)?.comments.length, 1);
  reply.text = "changed";
  keys(v, "e");
  assert.equal(composed.length, 1);
  assert.equal(opened.length, 1);
  keys(v, "E");
  assert.equal(comments.at(-1)?.comments[0]?.text, "changed");
  keys(v, "d");
  assert.equal(comments.at(-1)?.comments.length, 0);
  assert.doesNotMatch(screen(v), /changed/);
});

test("folded chunk shows its comment count", () => {
  const { v } = view();
  keys(v, "c", " ");
  assert.match(screen(v), /lines folded\)  1 comment/);
  assert.match(screen(v), /1 draft comment/);
});

test("comments on chunks no longer in the diff count as outdated", () => {
  const { v } = view({
    schema: "station/comments@1",
    comments: [{ id: "x", path: "src/a.ts", chunk: "gone", from: 0, to: 0, text: "old", created_at: 0 }],
  });
  assert.match(screen(v), /1 draft comment \(1 on outdated code\)/);
});

test("parseComments tolerates garbage and drops invalid entries", () => {
  assert.deepEqual(parseComments("nope"), emptyComments());
  assert.deepEqual(parseComments(null), emptyComments());
  const parsed = parseComments(
    JSON.stringify({ schema: "station/comments@1", comments: [{ id: 1 }, { id: "a", path: "p", chunk: "c", from: null, to: null, text: "t", created_at: 1 }] }),
  );
  assert.equal(parsed.comments.length, 1);
});

test("parseFolds tolerates garbage", () => {
  assert.deepEqual(parseFolds("nope"), emptyFolds());
  assert.deepEqual(parseFolds(null), emptyFolds());
});

test("comments navigator lists drafts in diff order with outdated last", () => {
  const { v, comments } = view();
  keys(v, "j", "c", "k", "\r", "j", "j", "c");
  const { v: w } = view({
    schema: "station/comments@1",
    comments: [
      { id: "x", path: "src/gone.ts", chunk: "gone", from: 0, to: 0, text: "stale note", created_at: 0 },
      ...(comments.at(-1)?.comments ?? []),
    ],
  });
  keys(w, "N");
  const text = screen(w);
  assert.match(text, /Comments 3/);
  const side = text.split("\n").filter((l) => l.includes("│")).map((l) => l.split("│").at(-1)).join("\n");
  const order = ["line 2", "whole chunk", "outdated"].map((s) => side.indexOf(s));
  assert.ok(order.every((i) => i !== -1), text);
  assert.ok(order[0]! < order[1]! && order[1]! < order[2]!, text);
  assert.match(text, /stale note/);
  assert.match(text, /E\/d edit\/delete/);
});

test("enter in the navigator jumps to the comment in line mode, unfolding", () => {
  const { v } = view();
  keys(v, "j", "c", " ", "g", "N", "\r");
  assert.doesNotMatch(screen(v), /lines folded/);
  assert.match(screen(v), /▶.*comment  whole chunk/);
  assert.match(screen(v), /E\/d edit\/delete/);
});

test("outdated drafts can be edited and deleted from the navigator", () => {
  const { v, comments, composed, reply } = view({
    schema: "station/comments@1",
    comments: [{ id: "x", path: "src/a.ts", chunk: "gone", from: 0, to: 0, text: "old", created_at: 0 }],
  });
  keys(v, "N", "\r");
  assert.match(screen(v), /Comments 1/);
  reply.text = "newer";
  keys(v, "e");
  assert.equal(composed.length, 0);
  keys(v, "E");
  assert.equal(composed[0]?.title, "src/a.ts · outdated");
  assert.equal(comments.at(-1)?.comments[0]?.text, "newer");
  keys(v, "d");
  assert.equal(comments.at(-1)?.comments.length, 0);
  assert.match(screen(v), /no draft comments/);
});

test("C toggles the sidebar back to files and esc returns to the diff", () => {
  const { v } = view();
  keys(v, "N");
  assert.match(screen(v), /Comments 0/);
  keys(v, "N");
  assert.match(screen(v), /Files 2/);
  assert.equal(v.handleEscape(), true);
  assert.match(screen(v), /enter lines/);
});

test("left folds a directory in the files tree and right unfolds it", () => {
  const { v } = view();
  keys(v, "\t");
  assert.match(screen(v), /▾ src\//);
  keys(v, "k");
  keys(v, "\x1b[D");
  assert.match(screen(v), /▸ src\//);
  assert.doesNotMatch(screen(v), /│[^│\n]*a\.ts/);
  keys(v, "j", "\r");
  assert.match(screen(v), /b\.txt/);
  keys(v, "\t", "\x1b[A", "\x1b[C");
  assert.match(screen(v), /▾ src\//);
  assert.match(screen(v), /│[^│\n]*a\.ts/);
});

test("left on a file moves to its directory", () => {
  const { v } = view();
  keys(v, "\t", "\x1b[D", "\x1b[D");
  assert.match(screen(v), /▸ src\//);
});

test("S in the navigator submits every listed draft and clears them", () => {
  const { v, submitted, comments } = view({
    schema: "station/comments@1",
    comments: [{ id: "x", path: "src/a.ts", chunk: "gone", from: null, to: null, text: "old", created_at: 0 }],
  });
  keys(v, "\r", "j", "V", "j", "c", "N", "S");
  const round = (submitted[0] ?? []) as DiffRoundComment[];
  assert.deepEqual(round.map((c) => c.target), ["diff", "diff"]);
  assert.equal(round.length, 2);
  const lines = round[0];
  assert.equal(lines?.anchor, "lines");
  assert.equal(lines?.outdated, false);
  assert.deepEqual(lines?.sides, ["old", "new"]);
  assert.deepEqual(lines?.old_lines, [2, 2]);
  assert.deepEqual(lines?.new_lines, [2, 2]);
  assert.equal(lines?.snippet, "-old\n+new");
  assert.equal(lines?.text, "looks odd");
  assert.deepEqual(
    { outdated: round[1]?.outdated, anchor: round[1]?.anchor, snippet: round[1]?.snippet },
    { outdated: true, anchor: "chunk", snippet: null },
  );
  assert.equal(comments.at(-1)?.comments.length, 0);
});

test("failed submit keeps the drafts", () => {
  const { v, submitted, comments, submitOk } = view();
  submitOk.ok = false;
  keys(v, "c", "N", "S");
  assert.equal(submitted.length, 1);
  assert.equal(comments.at(-1)?.comments.length, 1);
});

test("whole-chunk comment carries both line spans and the full body", () => {
  const { v, submitted } = view();
  keys(v, "c", "N", "S");
  const c = submitted[0]?.[0] as DiffRoundComment | undefined;
  assert.deepEqual([c?.old_lines, c?.new_lines], [[1, 2], [1, 3]]);
  assert.equal(c?.snippet, " context\n-old\n+new\n+added");
});

test("review context follows cue-review naming", () => {
  assert.equal(slugify("Feat/Some Thing"), "feat-some-thing");
  assert.equal(reviewContext("feat/x", null, null), "review-feat-x");
  assert.equal(reviewContext(null, null, "mine"), "mine");
  assert.throws(() => reviewContext(null, null, null), /--context/);
});

test("PR review rounds go to review-pr-N and reject --context", () => {
  assert.equal(reviewContext("feat/x", 42, null), "review-pr-42");
  assert.throws(() => reviewContext("feat/x", 42, "mine"), /--context/);
});

test("the navigator lists walkthrough drafts under their own group", () => {
  const { v, hub } = view();
  const walk = [{ tab: "walkthrough" as const, id: "w", title: "Room list price", where: "step 2/3", text: "why?", outdated: false }];
  const edited: string[] = [];
  hub.register("walkthrough", {
    entries: () => walk,
    edit: (id) => edited.push(id),
    remove: (ids) => walk.splice(0, walk.length, ...walk.filter((e) => !ids.includes(e.id))),
    round: () => [],
  });
  keys(v, "c");
  assert.match(screen(v), /2 draft comments \(C list\)/);
  assert.doesNotMatch(screen(v), /on the walkthrough/);
  keys(v, "N");
  const text = screen(v);
  assert.match(text, /Comments 2/);
  assert.ok(text.indexOf("Changes 1") < text.indexOf("Walkthrough 1"), text);
  assert.match(text, /Room list price step 2\/3/);
  keys(v, "j", "\r");
  assert.match(screen(v), /open the walkthrough tab to jump to this comment/);
  keys(v, "E");
  assert.deepEqual(edited, ["w"]);
  keys(v, "d");
  assert.match(screen(v), /Comments 1/);
  assert.doesNotMatch(screen(v), /Walkthrough 1/);
});

test("f folds every chunk but the current one, following j/k, without saving folds", () => {
  const { v, saved } = view();
  const text = (): string => screen(v);
  assert.doesNotMatch(text(), /folded/);
  v.handleInput("f");
  assert.match(text(), /\+ added/);
  assert.match(text(), /▸ line 21 .*function bar\(\).*\(3 lines folded\)/);
  assert.match(text(), /▸ line 1 .*\(2 lines folded\)/);
  v.handleInput("j");
  assert.doesNotMatch(text(), /\+ added/);
  assert.match(text(), /\+ y/);
  v.handleInput("f");
  assert.match(text(), /\+ added/);
  assert.match(text(), /\+ y/);
  assert.deepEqual(saved, []);
});

test("focus folds draw in one grey without diff backgrounds", () => {
  const { v } = view();
  v.handleInput("f");
  const row = v.render(100).find((l) => stripTerminalSequences(l).includes("function bar()")) ?? "";
  const sgr = row.match(/\x1b\[[0-9;]*m/g) ?? [];
  assert.ok(sgr.every((s) => s === C.faint || s === "\x1b[0m"));
});

test("line mode and comments work in the open chunk while focused", () => {
  const { v, comments } = view();
  keys(v, "f", "j", "\r", "j", "c");
  assert.equal(comments.at(-1)?.comments.length, 1);
  assert.match(screen(v), /looks odd/);
  assert.match(screen(v), /▸ line 1 /);
});

test("space does not fold while focused", () => {
  const { v, saved } = view();
  keys(v, "f", " ", "z");
  assert.deepEqual(saved, []);
  assert.match(screen(v), /\+ added/);
});

test("focus off brings back the manual folds", () => {
  const { v } = view();
  keys(v, "j", " ");
  assert.match(screen(v), /▸ line 21/);
  keys(v, "f", "k");
  assert.match(screen(v), /▸ line 21/);
  keys(v, "j");
  assert.match(screen(v), /\+ y/);
  keys(v, "f");
  assert.doesNotMatch(screen(v), /\+ y/);
});

test("tab-indented code keeps one width with focus on, off, and with highlights", () => {
  const filler = Array.from({ length: 12 }, (_, i) => `// ${i}`);
  const src = ["func a() int {", "\tx := 2", "\tif x > 1 {", "\t\treturn y", "\t}", "\treturn x", "}", ...filler, "func b() int {", "\tz := 3", "\treturn z", "}"];
  const goDiff = [
    "diff --git a/m.go b/m.go",
    "index 1111111..2222222 100644",
    "--- a/m.go",
    "+++ b/m.go",
    "@@ -1,4 +1,7 @@",
    " func a() int {",
    "-\tx := 1",
    "+\tx := 2",
    "+\tif x > 1 {",
    "+\t\treturn y",
    "+\t}",
    " \treturn x",
    " }",
    "@@ -17,4 +20,4 @@",
    " func b() int {",
    "-\tz := 1",
    "+\tz := 3",
    " \treturn z",
    " }",
  ].join("\n");
  const hl = highlightFile("m.go", { old: null, new: src.join("\n") });
  assert.ok(hl !== null);
  const highlights: Highlights = new Map([["m.go", hl]]);
  const { v } = view(emptyComments(), { diff: goDiff, highlights });
  const plain = view(emptyComments(), { diff: goDiff }).v;
  const col = (needle: string): number => {
    const rows = v.render(100);
    assert.ok(rows.every((l) => !l.includes("\t")));
    const row = rows.map(stripTerminalSequences).find((l) => l.includes(needle)) ?? "";
    return row.indexOf(needle);
  };
  const base = col("func a()");
  assert.equal(col("return y"), base + 8);
  v.handleInput("f");
  assert.equal(col("return y"), base + 8);
  plain.handleInput("f");
  assert.deepEqual(v.render(100).map(stripTerminalSequences), plain.render(100).map(stripTerminalSequences));
});

test("shift+up/down scroll a line; t lifts the chunk to the top, even the last", () => {
  const hunks: string[] = [];
  for (let i = 0; i < 8; i++) hunks.push(`@@ -${i * 10 + 1},2 +${i * 10 + 1},2 @@`, " ctx", `-old${i}`, `+new${i}`);
  const big = ["diff --git a/z.ts b/z.ts", "index 1111111..2222222 100644", "--- a/z.ts", "+++ b/z.ts", ...hunks].join("\n");
  const { v } = view(emptyComments(), { diff: big });
  const rows = process.stdout.rows;
  Object.defineProperty(process.stdout, "rows", { value: 15, configurable: true });
  try {
    const first = (): string => stripTerminalSequences(v.render(100)[2] ?? "");
    assert.match(first(), /z\.ts/);
    const second = (): string => stripTerminalSequences(v.render(100)[3] ?? "");
    assert.match(second(), /line 1/);
    v.handleInput("\x1b[1;2B");
    assert.match(first(), /z\.ts/);
    assert.match(second(), /ctx/);
    v.handleInput("\x1b[1;2A");
    assert.match(second(), /line 1/);
    keys(v, "j", "j", "j", "t");
    assert.match(first(), /z\.ts/);
    assert.match(second(), /line 31/);
    keys(v, "G", "t");
    assert.match(second(), /line 71/);
    v.handleInput("\x1b[1;2B");
    assert.match(second(), /line 71/);
    v.handleInput("k");
    assert.doesNotMatch(second(), /line 71/);
    assert.match(stripTerminalSequences(v.render(260).at(-1) ?? ""), /t top .* T hide/);
  } finally {
    Object.defineProperty(process.stdout, "rows", { value: rows, configurable: true });
  }
});

test("the file header sticks to the top while its rows scroll past", () => {
  const { v } = view();
  const rows = process.stdout.rows;
  Object.defineProperty(process.stdout, "rows", { value: 8, configurable: true });
  try {
    const first = (): string => stripTerminalSequences(v.render(100)[2] ?? "");
    v.render(100);
    keys(v, "\x1b[1;2B", "\x1b[1;2B", "\x1b[1;2B");
    assert.match(first(), /src\/a\.ts/);
    assert.doesNotMatch(screen(v), /function foo\(\)/);
  } finally {
    Object.defineProperty(process.stdout, "rows", { value: rows, configurable: true });
  }
});

test("moving down scrolls minimally instead of jumping the chunk to the top", () => {
  const hunks: string[] = [];
  for (let i = 0; i < 30; i++) hunks.push(`@@ -${i * 10 + 1},2 +${i * 10 + 1},2 @@`, " ctx", `-old${i}`, `+new${i}`);
  const big = ["diff --git a/z.ts b/z.ts", "index 1111111..2222222 100644", "--- a/z.ts", "+++ b/z.ts", ...hunks].join("\n");
  const packet = buildPacketFromDiff(big, {
    repoPath: "/tmp/r", branch: "b", baseSha: "a".repeat(40), headSha: "b".repeat(40), subject: "s", now: 0,
  });
  const v = new ChangesView({
    title: "t", subtitle: "sub", packet, folds: emptyFolds(), comments: emptyComments(), headMatches: true,
    onQuit: () => {}, onFolds: () => {}, onComments: () => {}, onCompose: (_r, done) => done(null),
    onOpen: () => {}, drafts: new Drafts((_rc, done) => done(true)), onCopy: () => {},
    repoPath: "/tmp/r",
  });
  const offset = (): number => (v as unknown as { offset: number }).offset;
  v.render(100);
  let prev = offset();
  for (let i = 0; i < 29; i++) {
    v.handleInput("j");
    v.render(100);
    assert.ok(offset() >= prev && offset() - prev <= 5, `step ${i}: ${prev} -> ${offset()}`);
    assert.match(v.render(100).map(stripTerminalSequences).join("\n"), new RegExp(`\\+ new${i + 1}\\b`));
    prev = offset();
  }
  for (let i = 0; i < 29; i++) {
    v.handleInput("k");
    v.render(100);
    assert.ok(offset() <= prev && prev - offset() <= 5, `up ${i}: ${prev} -> ${offset()}`);
    prev = offset();
  }
  assert.equal(offset(), 0);
});
