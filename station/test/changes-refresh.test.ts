import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { ChangesView } from "../src/changes.js";
import { Drafts } from "../src/drafts.js";
import { buildPacketFromDiff } from "../src/gen.js";
import type { Packet } from "../src/packet.js";
import { fromRange } from "../src/source.js";
import {
  type CommentState,
  type DraftComment,
  emptyComments,
  emptyFolds,
  loadComments,
  loadFolds,
  moveReviewState,
  saveComments,
  saveFolds,
} from "../src/state.js";

const ONE = [
  "diff --git a/a.ts b/a.ts",
  "index 1111111..2222222 100644",
  "--- a/a.ts",
  "+++ b/a.ts",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-old",
  "+new",
].join("\n");

const TWO = [
  ONE,
  "diff --git a/b.ts b/b.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/b.ts",
  "@@ -0,0 +1 @@",
  "+added",
].join("\n");

function packet(diff: string, head: string): Packet {
  return buildPacketFromDiff(diff, { repoPath: "/tmp/r", branch: "b", baseSha: "a".repeat(40), headSha: head.repeat(40), subject: "s", now: 0 });
}

function screen(v: ChangesView): string {
  return v.render(120).map(stripTerminalSequences).join("\n");
}

function view(onRefresh?: () => void): { v: ChangesView; saved: CommentState[] } {
  const saved: CommentState[] = [];
  const v = new ChangesView({
    title: "t", subtitle: "sub b0", packet: packet(ONE, "b"), folds: emptyFolds(), comments: emptyComments(), headMatches: true,
    onQuit: () => {}, onFolds: () => {}, onComments: (c) => saved.push(c), onCompose: (_r, done) => done("note"),
    repoPath: "/tmp/r", onOpen: () => {}, drafts: new Drafts((_rc, done) => done(true)), onCopy: () => {}, onRefresh,
  });
  return { v, saved };
}

function withHome<T>(fn: () => T): T {
  const home = process.env.HOME;
  process.env.HOME = mkdtempSync(join(tmpdir(), "station-home-"));
  try {
    return fn();
  } finally {
    process.env.HOME = home;
  }
}

const draft = (id: string): DraftComment => ({ id, path: "a.ts", chunk: "c", from: 0, to: 0, text: id, created_at: 1 });

test("r asks for a refresh and the key bar offers it only when refreshable", () => {
  let asked = 0;
  const { v } = view(() => asked++);
  assert.match(screen(v), /r refresh/);
  v.handleInput("R");
  assert.equal(asked, 1);
  assert.doesNotMatch(screen(view().v), /r refresh/);
});

test("update swaps in the new diff and keeps drafts on chunks that still exist", () => {
  const { v, saved } = view();
  v.handleInput("c");
  const comments = saved.at(-1) as CommentState;
  v.update({ title: "t2", subtitle: "sub c0", packet: packet(TWO, "c"), headMatches: true, comments });
  const out = screen(v);
  assert.match(out, /sub c0/);
  assert.match(out, /2 files/);
  assert.match(out, /\+ ?added/);
  assert.match(out, /1 draft comment/);
  assert.doesNotMatch(out, /outdated/);
  assert.match(out, /refreshed to aaaaaaa\.\.ccccccc/);
});

test("update to the same range says it is already up to date", () => {
  const { v } = view();
  v.update({ title: "t", subtitle: "sub b0", packet: packet(ONE, "b"), headMatches: true });
  assert.match(screen(v), /already up to date/);
});

test("drafts on chunks gone after an update are kept as outdated", () => {
  const { v, saved } = view();
  v.handleInput("c");
  const comments = saved.at(-1) as CommentState;
  const changed = ONE.replace("+new", "+newer");
  v.update({ title: "t", subtitle: "s", packet: packet(changed, "c"), headMatches: true, comments });
  assert.match(screen(v), /1 draft comment \(1 on outdated code\)/);
});

test("moveReviewState carries drafts and folds to the new key and clears the old one", () => {
  withHome(() => {
    saveComments("old", { schema: "station/comments@1", comments: [draft("a"), draft("b")] });
    saveFolds("old", { schema: "station/folds@1", files: ["a.ts"], chunks: ["x"] });
    saveComments("new", { schema: "station/comments@1", comments: [draft("b"), draft("c")] });
    const moved = moveReviewState("old", "new");
    assert.deepEqual(moved.comments.comments.map((c) => c.id), ["b", "c", "a"]);
    assert.deepEqual(moved.folds.files, ["a.ts"]);
    assert.deepEqual(loadComments("new"), moved.comments);
    assert.deepEqual(loadFolds("new"), moved.folds);
    assert.deepEqual(loadComments("old"), emptyComments());
    assert.deepEqual(loadFolds("old"), emptyFolds());
  });
});

test("moveReviewState with an unchanged key keeps the state", () => {
  withHome(() => {
    saveComments("k", { schema: "station/comments@1", comments: [draft("a")] });
    assert.deepEqual(moveReviewState("k", "k").comments.comments.map((c) => c.id), ["a"]);
    assert.deepEqual(loadComments("k").comments.map((c) => c.id), ["a"]);
  });
});

test("a branch review refreshes to commits made after it was opened", async () => {
  const dir = mkdtempSync(join(tmpdir(), "station-refresh-branch-"));
  const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const commit = (file: string): void => {
    writeFileSync(join(dir, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", file);
  };
  git("init", "-q", "-b", "master");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("remote", "add", "origin", "https://github.com/acme/widgets.git");
  commit("root.txt");
  git("update-ref", "refs/remotes/origin/master", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
  git("switch", "-q", "-c", "feat/a");
  commit("one.txt");
  const review = fromRange(dir, undefined);
  assert.deepEqual(review.packet.files.map((f) => f.path), ["one.txt"]);
  commit("two.txt");
  const next = await review.refresh!();
  assert.deepEqual(next.packet.files.map((f) => f.path), ["one.txt", "two.txt"]);
  assert.notEqual(next.key, review.key);
  assert.equal(next.packet.head_sha, git("rev-parse", "HEAD"));
});
