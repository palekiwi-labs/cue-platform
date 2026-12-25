import assert from "node:assert/strict";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { groupByRepo, inProject, rowLabel, rowTag, sortByLastCommit, type WorktreeRow, WorktreesView, worktreeCommits, worktreeRows } from "../src/worktrees.js";
import { C } from "../src/changes.js";
import { listWorktrees, openTmuxWindow, parseWorktrees, pullWorktree } from "../src/worktrees-source.js";

const PORCELAIN = `worktree /home/pl/code/acme/widgets
HEAD 1111111111111111111111111111111111111111
branch refs/heads/master

worktree /home/pl/worktrees/acme/widgets/feat/x
HEAD 2222222222222222222222222222222222222222
branch refs/heads/feat/x

worktree /home/pl/worktrees/acme/widgets/review
HEAD 3333333333333333333333333333333333333333
detached
locked

worktree /home/pl/code/acme/widgets/worktrees/gone
HEAD 4444444444444444444444444444444444444444
branch refs/heads/gone
prunable gitdir file points to non-existent location
`;

test("parses porcelain records: the main worktree first, detached, locked and prunable", () => {
  const rows = parseWorktrees(PORCELAIN);
  assert.deepEqual(
    rows.map((r) => [r.path, r.branch, r.head.slice(0, 1), r.root, r.detached, r.locked, r.prunable]),
    [
      ["/home/pl/code/acme/widgets", "master", "1", true, false, false, false],
      ["/home/pl/worktrees/acme/widgets/feat/x", "feat/x", "2", false, false, false, false],
      ["/home/pl/worktrees/acme/widgets/review", null, "3", false, true, true, false],
      ["/home/pl/code/acme/widgets/worktrees/gone", "gone", "4", false, false, false, true],
    ],
  );
});

function fixture(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), "station-worktrees-"));
  const git = (...args: string[]): string => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  git("remote", "add", "origin", "https://github.com/acme/widgets.git");
  writeFileSync(join(dir, "root.txt"), "root\n");
  git("add", "root.txt");
  git("commit", "-q", "-m", "root");
  git("update-ref", "refs/remotes/origin/master", "HEAD");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master");
  return { dir, git };
}

test("rows carry the base with its source, ahead/behind, dirty count and last commit", () => {
  const { dir, git } = fixture();
  const linked = mkdtempSync(join(tmpdir(), "station-worktrees-linked-"));
  git("worktree", "add", "-q", "-b", "feat/x", linked, "master");
  git("config", "branch.feat/x.base", "master");
  writeFileSync(join(linked, "wt.txt"), "wt\n");
  execFileSync("git", ["-C", linked, "add", "wt.txt"]);
  execFileSync("git", ["-C", linked, "commit", "-q", "-m", "wt"]);
  writeFileSync(join(linked, "dirty.txt"), "dirty\n");

  const rows = worktreeRows(dir, listWorktrees(dir));
  assert.equal(rows.length, 2);
  const root = rows.find((r) => r.root) as WorktreeRow;
  const feat = rows.find((r) => !r.root) as WorktreeRow;
  assert.equal(root.root, true);
  assert.equal(root.branch, "master");
  assert.deepEqual(root.base, { ref: "origin/master", source: "default", rev: "refs/remotes/origin/master" });
  assert.equal(root.ahead, 0);
  assert.equal(root.behind, 0);
  assert.equal(root.dirty, 0);
  assert.equal(feat.path, linked);
  assert.equal(feat.root, false);
  assert.deepEqual(feat.base, { ref: "master", source: "config", rev: "refs/heads/master" });
  assert.equal(feat.ahead, 1);
  assert.equal(feat.behind, 0);
  assert.equal(feat.dirty, 1);
  assert.ok(Date.parse(feat.lastCommit) > 0);
});

test("empty remote: rows render, the root has no base, linked rows count against the local default", () => {
  const { dir, git } = fixture();
  git("update-ref", "-d", "--no-deref", "refs/remotes/origin/HEAD");
  git("update-ref", "-d", "refs/remotes/origin/master");
  git("config", "init.defaultBranch", "master");
  const linked = mkdtempSync(join(tmpdir(), "station-worktrees-linked-"));
  git("worktree", "add", "-q", "-b", "feat/x", linked, "master");
  writeFileSync(join(linked, "wt.txt"), "wt\n");
  execFileSync("git", ["-C", linked, "add", "wt.txt"]);
  execFileSync("git", ["-C", linked, "commit", "-q", "-m", "wt"]);
  const rows = worktreeRows(dir, listWorktrees(dir));
  assert.equal(rows.length, 2);
  const root = rows.find((r) => r.root) as WorktreeRow;
  const feat = rows.find((r) => !r.root) as WorktreeRow;
  assert.deepEqual([root.base, root.ahead, root.behind, root.error], [{ ref: null, source: "none", rev: null }, null, null, false]);
  assert.deepEqual([feat.base, feat.ahead, feat.behind], [{ ref: "master", source: "local", rev: "refs/heads/master" }, 1, 0]);
  const view = new WorktreesView({ repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => [], onCopy: () => {}, onShell: () => {} });
  view.setRows(rows);
  const text = view.render(140).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(text, /feat\/x\s+master\s+↑1/);
  assert.match(text, /^\W?master\s+\d/m);
});

test("a linked worktree on the local default branch has no base", () => {
  const { dir, git } = fixture();
  git("update-ref", "-d", "--no-deref", "refs/remotes/origin/HEAD");
  git("update-ref", "-d", "refs/remotes/origin/master");
  git("config", "init.defaultBranch", "master");
  git("switch", "-q", "-c", "feat/x");
  const linked = mkdtempSync(join(tmpdir(), "station-worktrees-linked-"));
  git("worktree", "add", "-q", linked, "master");
  const rows = worktreeRows(dir, listWorktrees(dir));
  const master = rows.find((r) => r.branch === "master") as WorktreeRow;
  assert.equal(master.root, false);
  assert.deepEqual([master.base.source, master.ahead, master.behind], ["none", null, null]);
  const feat = rows.find((r) => r.branch === "feat/x") as WorktreeRow;
  assert.deepEqual([feat.base.ref, feat.ahead, feat.behind], ["master", 0, 0]);
});

test("nothing resolves: rows render with blank counts; a broken configured base is marked", () => {
  const { dir, git } = fixture();
  git("update-ref", "-d", "--no-deref", "refs/remotes/origin/HEAD");
  git("update-ref", "-d", "refs/remotes/origin/master");
  git("config", "init.defaultBranch", "trunk");
  git("branch", "-q", "-m", "master", "dev");
  const linked = mkdtempSync(join(tmpdir(), "station-worktrees-linked-"));
  git("worktree", "add", "-q", "-b", "feat/x", linked, "dev");
  git("config", "branch.feat/x.base", "gone");
  const rows = worktreeRows(dir, listWorktrees(dir));
  assert.equal(rows.length, 2);
  for (const r of rows) assert.deepEqual([r.ahead, r.behind, r.error], [null, null, false]);
  const view = new WorktreesView({ repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => [], onCopy: () => {}, onShell: () => {} });
  view.setRows(rows);
  const text = view.render(140).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  assert.match(text, /feat\/x\s+gone\?\s+\d/);
  assert.match(text, /^\W?dev\s+\d/m);
});

test("a failing row keeps its place with an error tag", () => {
  const { dir } = fixture();
  const entries = listWorktrees(dir);
  const broken = { ...entries[0], path: join(dir, "missing"), root: false, branch: "x", head: "f".repeat(40) } as (typeof entries)[0];
  const rows = worktreeRows(dir, [...entries, broken]);
  assert.equal(rows.length, 2);
  const bad = rows.find((r) => r.branch === "x") as WorktreeRow;
  assert.equal(bad.error, true);
  assert.equal(rowTag(bad), "error");
});

function row(path: string, branch: string | null, root = false): WorktreeRow {
  return {
    path,
    repo: "/home/pl/code/acme/widgets",
    repoSlug: "acme/widgets",
    context: null,
    branch,
    head: "2222222222222222222222222222222222222222",
    root,
    detached: branch === null,
    locked: false,
    prunable: false,
    base: { ref: "master", source: "config", rev: "refs/heads/master" },
    ahead: 1,
    behind: 0,
    dirty: 0,
    lastCommit: new Date().toISOString(),
    error: false,
  };
}

test("labels: branch name, short sha when detached, prunable/locked tags, none for root", () => {
  assert.equal(rowLabel(row("/a", "feat/x")), "feat/x");
  assert.equal(rowLabel(row("/a", null)), "2222222");
  assert.equal(rowTag(row("/a", "master", true)), "");
  assert.equal(rowTag({ ...row("/a", "gone"), prunable: true }), "prunable");
  assert.equal(rowTag({ ...row("/a", "x"), locked: true }), "locked");
  assert.equal(rowTag(row("/a", "x")), "");
});

test("the view keeps the selected worktree across a refresh and opens it on enter", () => {
  const rows = [row("/r", "master", true), row("/w", "feat/x")];
  let opened: WorktreeRow | undefined;
  let refreshes = 0;
  let quits = 0;
  const view = new WorktreesView({
    repo: "acme/widgets",
    onQuit: () => quits++,
    onOpen: (r) => (opened = r),
    onRefresh: () => {
      refreshes++;
      return rows;
    },
    onCopy: () => {},
    onShell: () => {},
  });
  view.setRows(rows);
  view.handleInput("j");
  view.handleInput("r");
  assert.equal(refreshes, 1);
  assert.equal(view.selected()?.path, "/w");
  view.handleInput("\r");
  assert.equal(opened?.path, "/w");
  view.handleInput("q");
  assert.equal(quits, 1);
});

test("a slow refresh that finishes last does not replace newer rows", async () => {
  const pending: ((rows: WorktreeRow[]) => void)[] = [];
  const view = new WorktreesView({
    repo: "acme/widgets",
    onQuit: () => {},
    onOpen: () => {},
    onRefresh: () => new Promise<WorktreeRow[]>((r) => pending.push(r)),
    onCopy: () => {},
    onShell: () => {},
  });
  view.handleInput("r");
  view.handleInput("r");
  pending[1]?.([row("/new", "feat/new")]);
  await new Promise((r) => setImmediate(r));
  pending[0]?.([row("/old", "feat/old")]);
  await new Promise((r) => setImmediate(r));
  assert.equal(view.selected()?.path, "/new");
});

test("all rows sort by last commit, newest first, the root included", () => {
  const at = (path: string, iso: string, root = false): WorktreeRow => ({ ...row(path, path, root), lastCommit: iso });
  const sorted = sortByLastCommit([
    at("/old", "2026-01-01T00:00:00Z"),
    at("/new", "2026-03-01T00:00:00Z"),
    at("/root", "2025-01-01T00:00:00Z", true),
    at("/mid", "2026-02-01T00:00:00Z"),
  ]);
  assert.deepEqual(sorted.map((r) => r.path), ["/new", "/mid", "/old", "/root"]);
});

test("render aligns columns, colours the root branch green and omits paths and zero counts", () => {
  const view = new WorktreesView({ repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => [], onCopy: () => {}, onShell: () => {} });
  const def = { ref: "origin/master", source: "default" as const, rev: "refs/remotes/origin/master" };
  view.setRows([
    { ...row("/home/pl/code/acme/widgets", "trunk", true), base: { ref: "dev", source: "config", rev: "refs/heads/dev" }, ahead: 0 },
    { ...row("/home/pl/worktrees/acme/widgets/feat/x", "feat/x"), dirty: 2 },
    { ...row("/home/pl/worktrees/acme/widgets/feat/longer", "feat/longer"), base: def, ahead: 12, behind: 340 },
  ]);
  const raw = view.render(140).join("\n");
  assert.match(raw, /\x1b\[38;2;126;231;135mtrunk/);
  assert.doesNotMatch(raw, /\x1b\[38;2;126;231;135mfeat\/x/);
  assert.doesNotMatch(raw, /\x1b\[1mtrunk/);
  const text = raw.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = text.split("\n");
  assert.match(text, /acme\/widgets\s+2 linked\s*$/m);
  assert.doesNotMatch(text, /\/home\/pl|~\//);
  assert.doesNotMatch(text, /↑0|↓0|origin\/master/);
  const root = lines.find((l) => l.includes("trunk")) as string;
  const featX = lines.find((l) => l.includes("feat/x")) as string;
  const longer = lines.find((l) => l.includes("feat/longer")) as string;
  assert.match(featX, /feat\/x\s+\*2\s+master\s+↑1\s+\d/);
  assert.match(longer, /feat\/longer\s+↑12\s+↓340\s+\d/);
  assert.doesNotMatch(text, /\broot\s{2}/);
  assert.match(root, /trunk\s+dev\s+\d/);
  assert.equal(root.trimEnd().length, featX.trimEnd().length);
  assert.equal(featX.trimEnd().length, longer.trimEnd().length);
  assert.equal(featX.indexOf("↑1") + 2, longer.indexOf("↑12") + 3);
  assert.equal(root.indexOf("dev"), featX.indexOf("master"));
  assert.match(text, /j\/k move\s+enter open\s+y copy branch\s+p copy path\s+t tmux window\s+r refresh\s+q quit/);
  assert.match(text, /1\/3/);
});

test("y copies the branch or detached sha, p the path, t opens a tmux window, with notices", () => {
  const copied: string[] = [];
  const shells: [string, string][] = [];
  let failShell = false;
  const view = new WorktreesView({
    repo: "acme/widgets",
    onQuit: () => {},
    onOpen: () => {},
    onRefresh: () => [],
    onCopy: (t) => copied.push(t),
    onShell: (path, name) => {
      if (failShell) throw new Error("not inside tmux");
      shells.push([path, name]);
    },
  });
  const plain = (): string => view.render(200).join("\n").replace(/\x1b\[[0-9;]*m/g, "");
  view.setRows([row("/w/feat/x", "feat/x"), row("/w/detached", null)]);
  view.handleInput("y");
  view.handleInput("p");
  view.handleInput("t");
  assert.match(plain(), /opened tmux window feat\/x/);
  view.handleInput("j");
  view.handleInput("y");
  assert.match(plain(), /copied 2{40}/);
  assert.deepEqual(copied, ["feat/x", "/w/feat/x", "2".repeat(40)]);
  assert.deepEqual(shells, [["/w/feat/x", "feat/x"]]);
  failShell = true;
  view.handleInput("t");
  assert.match(plain(), /shell failed: not inside tmux/);
  view.setRows([]);
  view.handleInput("y");
  assert.match(plain(), /copy failed: no worktree selected/);
});

test("openTmuxWindow refuses outside tmux", () => {
  assert.throws(() => openTmuxWindow("/tmp", "x", {}), /not inside tmux/);
});

test("listWorktrees hides station snapshots and supervisor runs, keeps legacy review and user detached ones", () => {
  const { dir, git } = fixture();
  const home = mkdtempSync(join(tmpdir(), "station-worktrees-home-"));
  const prev = { HOME: process.env.HOME, XDG: process.env.XDG_CACHE_HOME };
  process.env.HOME = home;
  delete process.env.XDG_CACHE_HOME;
  try {
    const key = join("local", dir);
    const add = (path: string): void => {
      git("worktree", "add", "-q", "--detach", path, "master");
    };
    add(join(home, ".cache", "station", key, "pr-7"));
    add(join(home, ".cache", "cue", "runs", key, "run-1"));
    add(join(dir, "worktrees", "review", "pr-8"));
    add(join(home, "elsewhere"));
    const paths = listWorktrees(dir).map((e) => e.path);
    assert.deepEqual(paths.sort(), [dir, join(dir, "worktrees", "review", "pr-8"), join(home, "elsewhere")].sort());
  } finally {
    if (prev.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = prev.HOME;
    if (prev.XDG !== undefined) process.env.XDG_CACHE_HOME = prev.XDG;
  }
});

test("worktreeCommits lists commits ahead of base, nothing when none are ahead", () => {
  const { dir, git } = fixture();
  const linked = mkdtempSync(join(tmpdir(), "station-worktrees-linked-"));
  git("worktree", "add", "-q", "-b", "feat/x", linked, "master");
  git("config", "branch.feat/x.base", "master");
  writeFileSync(join(linked, "wt.txt"), "wt\n");
  execFileSync("git", ["-C", linked, "add", "wt.txt"]);
  execFileSync("git", ["-C", linked, "commit", "-q", "-m", "wt"]);
  const rows = worktreeRows(dir, listWorktrees(dir));
  const root = rows.find((r) => r.root) as WorktreeRow;
  const feat = rows.find((r) => !r.root) as WorktreeRow;
  assert.deepEqual(worktreeCommits(root), []);
  assert.deepEqual(worktreeCommits(feat).map((c) => c.subject), ["wt"]);
  assert.throws(() => worktreeCommits({ ...feat, base: { ref: "gone", source: "broken", rev: null } }), /does not resolve/);
});

test("commits pane: on by default, C toggles, tab focuses, enter opens the commit, r reloads", () => {
  const rows = [row("/r", "master", true), row("/w", "feat/x")];
  const commit = (sha: string, subject: string) => ({ sha: sha.repeat(40), subject, author: "t", time: 0, unpushed: false });
  const loads: string[] = [];
  const opened: [string, string][] = [];
  const view = new WorktreesView({
    repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => rows, onCopy: () => {}, onShell: () => {},
    commits: (r) => {
      loads.push(r.path);
      return r.path === "/w" ? [commit("a", "second"), commit("b", "first")] : [];
    },
    onOpenCommit: (r, sha) => opened.push([r.path, sha]),
  });
  view.setRows(rows);
  const screen = (): string => view.render(120).map(stripTerminalSequences).join("\n");
  assert.match(screen(), /Commits 0/);
  view.handleInput("\t");
  assert.match(screen(), /tab commits/);
  view.handleInput("j");
  assert.match(screen(), /Commits 2/);
  assert.match(screen(), /aaaaaaa  \d{4}-\d{2}-\d{2}  t\s+second/);
  view.handleInput("j");
  assert.equal(view.selected()?.path, "/r");
  view.handleInput("k");
  assert.deepEqual(loads, ["/r", "/w"]);
  view.handleInput("\t");
  view.handleInput("j");
  view.handleInput("\r");
  assert.deepEqual(opened, [["/w", "b".repeat(40)]]);
  assert.equal(view.handleEscape(), true);
  assert.equal(view.handleEscape(), false);
  view.handleInput("r");
  screen();
  assert.deepEqual(loads, ["/r", "/w", "/w"]);
  view.handleInput("C");
  assert.doesNotMatch(screen(), /Commits/);
  view.handleInput("C");
  assert.match(screen(), /Commits 2/);
});

const PROJECT = {
  address: "acme/widgets/proj",
  subtree: new Set(["acme/widgets/proj", "acme/gears/sub"]),
};

function projectRows(): WorktreeRow[] {
  const at = (r: WorktreeRow, lastCommit: string, extra: Partial<WorktreeRow> = {}): WorktreeRow => ({ ...r, lastCommit, ...extra });
  return [
    at(row("/w/gears", "master", true), "2024-01-01T00:00:00Z", { repoSlug: "acme/gears" }),
    at(row("/w/a", "feat/a"), "2024-01-05T00:00:00Z", { context: "acme/gears/sub", repoSlug: "acme/gears" }),
    at(row("/w/widgets", "main", true), "2024-01-02T00:00:00Z"),
    at(row("/w/b", "feat/b"), "2024-01-04T00:00:00Z", { context: "acme/other/x" }),
    at(row("/w/c", "feat/c"), "2024-01-03T00:00:00Z", { context: "acme/widgets/proj" }),
  ];
}

test("groupByRepo puts roots first and orders groups by newest commit", () => {
  const groups = groupByRepo(projectRows());
  assert.deepEqual(groups.map((g) => g.name), ["gears", "widgets"]);
  assert.deepEqual(groups.map((g) => g.rows.map((r) => r.path)), [["/w/gears", "/w/a"], ["/w/widgets", "/w/b", "/w/c"]]);
});

test("project mode groups by repo, filters to linked branches by default and f shows all", () => {
  const rows = projectRows();
  assert.deepEqual(rows.map((r) => inProject(r, PROJECT)), [false, true, false, false, true]);
  const view = new WorktreesView({
    repo: "acme/widgets", project: PROJECT, onQuit: () => {}, onOpen: () => {}, onRefresh: () => rows, onCopy: () => {}, onShell: () => {},
  });
  view.setRows(rows);
  let out = view.render(200).map((l) => stripTerminalSequences(l).trimEnd());
  assert.match(out[1] ?? "", /acme\/widgets\/proj\s+2 in project\s+project$/);
  assert.doesNotMatch(out[1] ?? "", /linked/);
  const body = out.join("\n");
  assert.match(body, /^ ▾ gears\/\n.{3}feat\/a.*acme\/gears\/sub\n ▾ widgets\/\n.{3}feat\/c.*acme\/widgets\/proj$/m);
  assert.doesNotMatch(body, /feat\/b|^.{3}(master|main)\b/m);
  assert.match(out.at(-1) ?? "", /f all/);
  assert.equal(view.selected()?.path, "/w/a");
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    view.handleInput("j");
    seen.push(view.selected()?.path ?? "");
  }
  assert.deepEqual(seen, ["", "/w/c", "", "/w/a"]);
  view.handleInput("k");
  assert.equal(view.selected(), undefined);
  view.handleInput("k");
  assert.equal(view.selected()?.path, "/w/c");
  view.handleInput("f");
  out = view.render(200).map((l) => stripTerminalSequences(l).trimEnd());
  assert.match(out[1] ?? "", /2 in project\s+all$/);
  assert.match(out.join("\n"), /main.*\n.*feat\/b.*acme\/other\/x\n.*feat\/c/);
  assert.equal(view.selected()?.path, "/w/c");
  assert.match(out.at(-1) ?? "", /f project only/);
});

test("in all, rows neither root nor project-linked are dimmed", () => {
  const rows = projectRows();
  const view = new WorktreesView({
    repo: "acme/widgets", project: PROJECT, onQuit: () => {}, onOpen: () => {}, onRefresh: () => rows, onCopy: () => {}, onShell: () => {},
  });
  view.setRows(rows);
  view.handleInput("f");
  const lines = view.render(200);
  const line = (name: string): string => lines.find((l) => stripTerminalSequences(l).includes(name)) ?? "";
  assert.ok(line("feat/b").includes(C.faint + "feat/b"));
  assert.ok(!line("feat/c").includes(C.faint + "feat/c"));
  assert.ok(!line("main").includes(C.faint + "main"));
});

test("without a project f does nothing and no repo or context column is shown", () => {
  const rows = [row("/w/a", "feat/a"), { ...row("/w/b", "feat/b"), context: "acme/other/x" }];
  const view = new WorktreesView({ repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => rows, onCopy: () => {}, onShell: () => {} });
  view.setRows(rows);
  view.handleInput("f");
  const out = view.render(200).map(stripTerminalSequences).join("\n");
  assert.match(out, /feat\/b/);
  assert.doesNotMatch(out, /acme\/other/);
  assert.doesNotMatch(out, /project only/);
});

test("rows read the branch cue-context and carry repo path and slug", () => {
  const { dir, git } = fixture();
  git("config", "branch.master.cue-context", "acme/widgets/proj");
  const [master] = worktreeRows(dir, listWorktrees(dir), "acme/widgets");
  assert.equal(master?.context, "acme/widgets/proj");
  assert.equal(master?.repo, dir);
  assert.equal(master?.repoSlug, "acme/widgets");
});

test("project mode navigates repo groups like a file tree", () => {
  const rows = projectRows();
  const opened: string[] = [];
  const copied: string[] = [];
  const view = new WorktreesView({
    repo: "acme/widgets", project: PROJECT, onQuit: () => {}, onOpen: (r) => opened.push(r.path), onRefresh: () => rows,
    onCopy: (t) => copied.push(t), onShell: () => {},
  });
  view.setRows(rows);
  const screen = (): string => view.render(200).map((l) => stripTerminalSequences(l).trimEnd()).join("\n");
  view.handleInput("\x1b[D");
  assert.equal(view.selected(), undefined);
  view.handleInput("\x1b[D");
  assert.match(screen(), /^▌▸ gears\/\n ▾ widgets\//m);
  assert.doesNotMatch(screen(), /feat\/a/);
  view.handleInput("y");
  view.handleInput("\r");
  assert.deepEqual(copied, []);
  assert.deepEqual(opened, []);
  assert.match(screen(), /feat\/a/);
  view.handleInput("o");
  assert.match(screen(), /feat\/a/);
  view.handleInput("\r");
  assert.doesNotMatch(screen(), /feat\/a/);
  view.handleInput("\x1b[C");
  assert.match(screen(), /feat\/a/);
  view.handleInput("\x1b[C");
  assert.equal(view.selected()?.path, "/w/a");
  view.handleInput("l");
  assert.deepEqual(opened, []);
  view.handleInput("\r");
  assert.deepEqual(opened, ["/w/a"]);
  view.handleInput("h");
  assert.equal(view.selected()?.path, "/w/a");
  view.handleInput("\x1b[D");
  assert.equal(view.selected(), undefined);
  view.handleInput("\x1b[C");
  assert.equal(view.selected()?.path, "/w/a");
  const lines = view.render(200).map(stripTerminalSequences);
  const col = (name: string): number => {
    const l = lines.find((x) => x.includes(name)) ?? "";
    return l.indexOf(name);
  };
  assert.equal(col("feat/a"), col("feat/c"));
});

function pullFixture(): { origin: string; clone: string; push: (msg: string) => void } {
  const { dir, git } = fixture();
  const origin = mkdtempSync(join(tmpdir(), "station-worktrees-origin-"));
  execFileSync("git", ["init", "-q", "--bare", "-b", "master", origin]);
  git("remote", "set-url", "origin", origin);
  git("push", "-q", "origin", "master");
  const clone = mkdtempSync(join(tmpdir(), "station-worktrees-clone-"));
  execFileSync("git", ["clone", "-q", origin, clone]);
  const push = (msg: string): void => {
    writeFileSync(join(dir, `${msg}.txt`), `${msg}\n`);
    git("add", `${msg}.txt`);
    git("commit", "-q", "-m", msg);
    git("push", "-q", "origin", "master");
  };
  return { origin, clone, push };
}

test("pullWorktree fast-forwards from upstream and counts new commits", async () => {
  const { clone, push } = pullFixture();
  assert.equal(await pullWorktree(clone, "master"), "master: up to date");
  push("one");
  push("two");
  assert.equal(await pullWorktree(clone, "master"), "master: 2 new commits");
});

test("pullWorktree refuses without upstream, detached, and when not a fast-forward", async () => {
  const { clone, push } = pullFixture();
  const git = (...args: string[]): string => execFileSync("git", ["-C", clone, ...args], { encoding: "utf8" });
  git("config", "user.name", "t");
  git("config", "user.email", "t@t");
  await assert.rejects(pullWorktree(clone, null), /detached HEAD/);
  git("checkout", "-q", "-b", "local");
  await assert.rejects(pullWorktree(clone, "local"), /^Error: no upstream for local$/);
  git("checkout", "-q", "master");
  writeFileSync(join(clone, "mine.txt"), "mine\n");
  git("add", "mine.txt");
  git("commit", "-q", "-m", "mine");
  push("theirs");
  await assert.rejects(pullWorktree(clone, "master"), (e: Error) => /^fatal:/.test(e.message) && !e.message.includes("\n"));
});

test("u pulls the selected worktree in the background, then refreshes and reports", async () => {
  const rows = [row("/w/a", "feat/a")];
  let refreshed = 0;
  let renders = 0;
  let finish: (v: string) => void = () => {};
  let fail: (e: Error) => void = () => {};
  const pulls: string[] = [];
  const view = new WorktreesView({
    repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onCopy: () => {}, onShell: () => {},
    onRefresh: () => {
      refreshed++;
      return rows;
    },
    onPull: (r) => {
      pulls.push(r.path);
      return new Promise((res, rej) => {
        finish = res;
        fail = rej;
      });
    },
    requestRender: () => renders++,
  });
  view.setRows(rows);
  const footer = (): string => stripTerminalSequences(view.render(200).at(-1) ?? "");
  assert.match(footer(), /u pull/);
  view.handleInput("u");
  assert.match(footer(), /pulling feat\/a\.\.\./);
  view.handleInput("u");
  assert.match(footer(), /already pulling feat\/a/);
  assert.deepEqual(pulls, ["/w/a"]);
  finish("feat/a: 1 new commit");
  await new Promise((r) => setImmediate(r));
  assert.equal(refreshed, 1);
  assert.equal(renders, 1);
  assert.match(footer(), /feat\/a: 1 new commit/);
  view.handleInput("u");
  fail(new Error("no upstream for feat/a"));
  await new Promise((r) => setImmediate(r));
  const last = view.render(200).at(-1) ?? "";
  assert.ok(last.includes(C.del));
  assert.match(stripTerminalSequences(last), /pull feat\/a failed: no upstream for feat\/a/);
});

test("without onPull, u does nothing and the footer omits it", () => {
  const rows = [row("/w/a", "feat/a")];
  const view = new WorktreesView({ repo: "acme/widgets", onQuit: () => {}, onOpen: () => {}, onRefresh: () => rows, onCopy: () => {}, onShell: () => {} });
  view.setRows(rows);
  view.handleInput("u");
  const footer = stripTerminalSequences(view.render(200).at(-1) ?? "");
  assert.doesNotMatch(footer, /pull/);
});
