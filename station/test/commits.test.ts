import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { ChangesView } from "../src/changes.js";
import { commitDate, commitPacket, listCommits } from "../src/commits.js";
import { Drafts } from "../src/drafts.js";
import { emptyComments, emptyFolds } from "../src/state.js";

function fixture(): { dir: string; git: (...args: string[]) => string; commit: (file: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "station-commits-"));
  const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  const commit = (file: string): string => {
    writeFileSync(join(dir, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", `add ${file}`);
    return git("rev-parse", "HEAD");
  };
  return { dir, git, commit };
}

test("commits are listed newest first with those past the upstream marked unpushed", () => {
  const { dir, git, commit } = fixture();
  const base = commit("root.txt");
  git("switch", "-q", "-c", "feat");
  const a = commit("a.txt");
  git("update-ref", "refs/remotes/origin/feat", a);
  git("config", "branch.feat.remote", "origin");
  git("config", "branch.feat.merge", "refs/heads/feat");
  git("remote", "add", "origin", "https://example.com/r.git");
  const b = commit("b.txt");
  const list = listCommits(dir, base, b, false);
  assert.deepEqual(list.map((c) => [c.sha, c.subject, c.unpushed]), [[b, "add b.txt", true], [a, "add a.txt", false]]);
});

test("without an upstream, commits on no remote ref are unpushed", () => {
  const { dir, git, commit } = fixture();
  const base = commit("root.txt");
  git("switch", "-q", "-c", "feat");
  const a = commit("a.txt");
  git("update-ref", "refs/remotes/origin/other", a);
  const b = commit("b.txt");
  assert.deepEqual(listCommits(dir, base, b, false).map((c) => c.unpushed), [true, false]);
});

test("PR snapshots have no unpushed commits", () => {
  const { dir, commit } = fixture();
  const base = commit("root.txt");
  const a = commit("a.txt");
  assert.deepEqual(listCommits(dir, base, a, true).map((c) => c.unpushed), [false]);
});

test("a commit packet holds only that commit's diff, root commits included", () => {
  const { dir, commit } = fixture();
  const root = commit("root.txt");
  commit("a.txt");
  const b = commit("b.txt");
  assert.deepEqual(commitPacket(dir, b).files.map((f) => f.path), ["b.txt"]);
  assert.deepEqual(commitPacket(dir, root).files.map((f) => f.path), ["root.txt"]);
});

test("selecting a commit narrows the diff and all commits restores the range", () => {
  const { dir, commit } = fixture();
  const base = commit("root.txt");
  commit("a.txt");
  const b = commit("b.txt");
  const full = commitPacket(dir, b);
  const rangePacket = { ...full };
  const copied: string[] = [];
  const commits = listCommits(dir, base, b, false);
  const v = new ChangesView({
    title: "range", subtitle: "s", packet: rangePacket, folds: emptyFolds(), comments: emptyComments(), headMatches: true,
    onQuit: () => {}, onFolds: () => { throw new Error("folds saved in commit view"); }, onComments: () => {}, onCompose: (_r, done) => done(null),
    repoPath: "/tmp/r", onOpen: () => {}, drafts: new Drafts((_rc, done) => done(true)), onCopy: (t) => copied.push(t),
    commits: () => listCommits(dir, base, b, false),
    onCommit: (sha) => ({ packet: commitPacket(dir, sha) }),
  });
  const screen = (): string => v.render(120).map(stripTerminalSequences).join("\n");
  v.handleInput("C");
  assert.match(screen(), /Commits 2/);
  assert.match(screen(), /all commits/);
  assert.match(screen(), /[0-9a-f]{7}  (\d{4}-\d{2}-\d{2}|\d{2}:\d{2}\s{5})  t\s+add b\.txt/);
  v.handleInput("{");
  assert.match(screen(), /commit [0-9a-f]{7}  add b\.txt/);
  v.handleInput("\t");
  v.handleInput("\t");
  v.handleInput("j");
  v.handleInput("y");
  assert.deepEqual(copied, [commits[1]?.sha]);
  assert.match(screen(), /copied [0-9a-f]{40}/);
  v.handleInput("\r");
  assert.match(screen(), /commit [0-9a-f]{7}  add a\.txt/);
  assert.match(screen(), /1 files/);
  v.handleInput("\t");
  v.handleInput(" ");
  v.handleInput("C");
  assert.doesNotMatch(screen(), /Commits 2/);
  assert.equal(v.handleEscape(), true);
  assert.match(screen(), /^ range/);
});

test("commitDate shows the clock time for today and the date before today", () => {
  const now = new Date(2026, 11, 14, 15, 30).getTime();
  const at = (d: Date): number => Math.floor(d.getTime() / 1000);
  assert.equal(commitDate(at(new Date(2026, 11, 14, 9, 5)), now), "09:05     ");
  assert.equal(commitDate(at(new Date(2026, 11, 14, 0, 0)), now), "00:00     ");
  assert.equal(commitDate(at(new Date(2026, 11, 13, 23, 59)), now), "2026-12-13");
  assert.equal(commitDate(at(new Date(2025, 0, 2, 12, 0)), now), "2025-01-02");
});

test("openCommit opens the pane narrowed to the commit", () => {
  const { dir, commit } = fixture();
  const base = commit("root.txt");
  const a = commit("a.txt");
  const b = commit("b.txt");
  const v = new ChangesView({
    title: "range", subtitle: "s", packet: commitPacket(dir, b), folds: emptyFolds(), comments: emptyComments(), headMatches: true,
    onQuit: () => {}, onFolds: () => {}, onComments: () => {}, onCompose: (_r, done) => done(null),
    repoPath: "/tmp/r", onOpen: () => {}, drafts: new Drafts((_rc, done) => done(true)), onCopy: () => {},
    commits: () => listCommits(dir, base, b, false),
    onCommit: (sha) => ({ packet: commitPacket(dir, sha) }),
  });
  v.openCommit(a);
  const screen = v.render(120).map(stripTerminalSequences).join("\n");
  assert.match(screen, /commit [0-9a-f]{7}  add a\.txt/);
  assert.match(screen, /Commits 2/);
  assert.match(screen, /● [0-9a-f]{7}  \S+\s+t\s+add a\.txt/);
  v.openCommit(base);
  assert.match(v.render(120).map(stripTerminalSequences).join("\n"), /not in this range/);
});
