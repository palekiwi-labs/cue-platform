import { spawnSync } from "node:child_process";
import { worktreeLayout } from "../../src/lib/worktree-paths.js";
import { run, runAsync } from "./git.js";

export interface WorktreeEntry {
  path: string;
  branch: string | null;
  head: string;
  root: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
}

export function parseWorktrees(porcelain: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of porcelain.split("\n")) {
    if (line === "") {
      current = null;
      continue;
    }
    const sp = line.indexOf(" ");
    const key = sp === -1 ? line : line.slice(0, sp);
    const value = sp === -1 ? "" : line.slice(sp + 1);
    if (key === "worktree") {
      current = { path: value, branch: null, head: "", root: false, detached: false, locked: false, prunable: false };
      entries.push(current);
    } else if (current !== null) {
      if (key === "HEAD") current.head = value;
      else if (key === "branch") current.branch = value.replace(/^refs\/heads\//, "");
      else if (key === "detached") current.detached = true;
      else if (key === "locked") current.locked = true;
      else if (key === "prunable") current.prunable = true;
    }
  }
  const first = entries[0];
  if (first !== undefined) first.root = true;
  return entries;
}

export function listWorktrees(repo: string): WorktreeEntry[] {
  const entries = parseWorktrees(run(repo, ["worktree", "list", "--porcelain"]));
  const root = entries[0]?.path;
  if (root === undefined) return entries;
  const layout = worktreeLayout();
  return entries.filter((e) => e.root || !layout.isToolOwned(root, e.path));
}

export function openTmuxWindow(path: string, name: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env.TMUX === undefined || env.TMUX === "") throw new Error("not inside tmux");
  const res = spawnSync("tmux", ["new-window", "-c", path, "-n", name], { encoding: "utf8" });
  if (res.status !== 0) throw new Error((res.stderr || res.error?.message || "tmux new-window failed").trim());
}

function gitError(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const marker = text.indexOf("failed: ");
  const detail = marker === -1 ? text : text.slice(marker + "failed: ".length);
  const lines = detail.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  return lines.find((l) => /^(fatal|error):/.test(l)) ?? lines[0] ?? text;
}

/** Fast-forwards the worktree's branch from its upstream; resolves to a summary, rejects with git's error line. */
export async function pullWorktree(path: string, branch: string | null): Promise<string> {
  if (branch === null) throw new Error("detached HEAD has no upstream");
  try {
    await runAsync(path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  } catch {
    throw new Error(`no upstream for ${branch}`);
  }
  try {
    const before = (await runAsync(path, ["rev-parse", "HEAD"])).trim();
    await runAsync(path, ["pull", "--ff-only", "--quiet"]);
    const count = Number((await runAsync(path, ["rev-list", "--count", `${before}..HEAD`])).trim());
    return count === 0 ? `${branch}: up to date` : `${branch}: ${count} new commit${count === 1 ? "" : "s"}`;
  } catch (e) {
    throw new Error(gitError(e));
  }
}
