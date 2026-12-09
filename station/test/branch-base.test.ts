import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { branchBase, fromRange } from "../src/source.js";

function fixture(): { dir: string; git: (...args: string[]) => string; commit: (file: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), "station-branch-base-"));
  const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("remote", "add", "origin", "https://github.com/acme/widgets.git");
  const commit = (file: string): string => {
    writeFileSync(join(dir, file), `${file}\n`);
    git("add", file);
    git("commit", "-q", "-m", file);
    return git("rev-parse", "HEAD");
  };
  commit("root.txt");
  git("update-ref", "refs/remotes/origin/master", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
  return { dir, git, commit };
}

test("without a configured base the branch is based on origin/HEAD", () => {
  const { dir, git } = fixture();
  git("switch", "-q", "-c", "feat/a");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "origin/master", source: "default" });
});

test("a configured local-only base is used as is", () => {
  const { dir, git } = fixture();
  git("switch", "-q", "-c", "spike/x");
  git("switch", "-q", "-c", "feat/a");
  git("config", "branch.feat/a.base", "spike/x");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "spike/x", source: "config" });
});

test("the remote-tracking base wins when it is ahead of the local one", () => {
  const { dir, git, commit } = fixture();
  git("switch", "-q", "-c", "spike/x");
  git("update-ref", "refs/remotes/origin/spike/x", commit("remote.txt"));
  git("reset", "-q", "--hard", "HEAD~1");
  git("switch", "-q", "-c", "feat/a");
  git("config", "branch.feat/a.base", "spike/x");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "origin/spike/x", source: "config" });
});

test("the local base wins when it is ahead of the remote-tracking one", () => {
  const { dir, git, commit } = fixture();
  git("switch", "-q", "-c", "spike/x");
  git("update-ref", "refs/remotes/origin/spike/x", "HEAD");
  commit("local.txt");
  git("switch", "-q", "-c", "feat/a");
  git("config", "branch.feat/a.base", "spike/x");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "spike/x", source: "config" });
});

test("a configured base that does not resolve is broken, not the default", () => {
  const { dir, git } = fixture();
  git("switch", "-q", "-c", "feat/a");
  git("config", "branch.feat/a.base", "gone");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "gone", source: "broken" });
  assert.throws(() => fromRange(dir, undefined), /branch\.feat\/a\.base = gone does not resolve/);
});

function bare(branch: string): ReturnType<typeof fixture> {
  const f = fixture();
  f.git("update-ref", "-d", "--no-deref", "refs/remotes/origin/HEAD");
  f.git("update-ref", "-d", "refs/remotes/origin/master");
  if (branch !== "master") f.git("branch", "-q", "-m", "master", branch);
  f.git("config", "init.defaultBranch", branch);
  return f;
}

test("main without origin/HEAD: origin/main is the default base", () => {
  const { dir, git } = bare("main");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("switch", "-q", "-c", "feat/a");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "origin/main", source: "default" });
});

test("origin/main is preferred over a local master", () => {
  const { dir, git } = bare("main");
  git("branch", "-q", "master");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  assert.deepEqual(branchBase(dir, "master"), { ref: "origin/main", source: "default" });
});

test("empty remote: the local default branch is the base, but not for itself", () => {
  const { dir, git, commit } = bare("master");
  assert.deepEqual(branchBase(dir, "master"), { ref: null, source: "none" });
  git("switch", "-q", "-c", "feat/a");
  commit("feature.txt");
  assert.deepEqual(branchBase(dir, "feat/a"), { ref: "master", source: "local" });
  const review = fromRange(dir, undefined);
  assert.deepEqual(review.packet.files.map((f) => f.path), ["feature.txt"]);
  assert.match(review.subtitle, /base master \(local\)/);
});

test("nothing resolves: no base, and station branch says so", () => {
  const { dir, git } = bare("master");
  git("config", "init.defaultBranch", "trunk");
  git("branch", "-q", "-m", "master", "dev");
  assert.deepEqual(branchBase(dir, "dev"), { ref: null, source: "none" });
  assert.throws(() => fromRange(dir, undefined), /no base for dev/);
});

test("on the local default branch station branch has no base", () => {
  const { dir } = bare("master");
  assert.throws(() => fromRange(dir, undefined), /no base for master/);
});

test("station branch shows only the branch's own changes against its configured base", () => {
  const { dir, git, commit } = fixture();
  git("switch", "-q", "-c", "spike/x");
  commit("spike.txt");
  git("switch", "-q", "-c", "feat/a");
  commit("feature.txt");
  git("config", "branch.feat/a.base", "spike/x");
  const review = fromRange(dir, undefined);
  assert.deepEqual(review.packet.files.map((f) => f.path), ["feature.txt"]);
  assert.match(review.subtitle, /base spike\/x \(config\)/);
});

test("station branch without a configured base says the base is the default", () => {
  const { dir, git, commit } = fixture();
  git("switch", "-q", "-c", "feat/a");
  commit("feature.txt");
  const review = fromRange(dir, undefined);
  assert.deepEqual(review.packet.files.map((f) => f.path), ["feature.txt"]);
  assert.match(review.subtitle, /base origin\/master \(default\)/);
});
