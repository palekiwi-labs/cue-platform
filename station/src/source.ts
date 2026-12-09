import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { worktreeLayout } from "../../src/lib/worktree-paths.js";
import { buildPacketFromDiff, diffRange } from "./gen.js";
import { catFiles, run, runAsync, spawnAsync } from "./git.js";
import { highlightFile, type Highlights } from "./highlight.js";
import type { Packet } from "./packet.js";

export interface Review {
  key: string;
  title: string;
  subtitle: string;
  repoPath: string;
  packet: Packet;
  highlights: Highlights;
  repo: string;
  branch: string | null;
  pr: number | null;
  cueDir: string | null;
  /** Resolves the review again from its refs, picking up commits made since it was opened. */
  refresh?: () => Promise<Review>;
}

function topLevel(cwd: string): string {
  return run(cwd, ["rev-parse", "--show-toplevel"]).trim();
}

function mainRepo(cwd: string): string {
  const common = run(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  return dirname(common);
}

export function repoSlug(repo: string): string {
  const url = run(repo, ["remote", "get-url", "origin"]).trim();
  const m = url.match(/github\.com[:/](.+?)(\.git)?$/);
  return m?.[1] ?? repo;
}

interface GhPr {
  number: number;
  title: string;
  url: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
}

async function ghPr(repo: string, number: string): Promise<GhPr> {
  const out = await spawnAsync(
    "gh",
    ["pr", "view", number, "--json", "number,title,url,baseRefName,headRefName,headRefOid"],
    repo,
  );
  return JSON.parse(out) as GhPr;
}

export interface PrSummary {
  number: number;
  title: string;
  url: string;
  author: string;
  baseRef: string;
  headRef: string;
  defaultBranch: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  reviewDecision: string;
  requested: string[];
}

export function prRepo(cwd: string): string | null {
  try {
    const repo = mainRepo(cwd);
    return /github\.com[:/]/.test(run(repo, ["remote", "get-url", "origin"])) ? repo : null;
  } catch {
    return null;
  }
}

export async function ensureWorktree(repo: string, path: string, sha: string): Promise<void> {
  if (existsSync(path)) {
    await runAsync(path, ["checkout", "-q", "--detach", sha]);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  await runAsync(repo, ["worktree", "add", "-q", "--detach", path, sha]);
}

function highlights(repoPath: string, packet: Packet): Highlights {
  const specs: string[] = [];
  const slots: { path: string; side: "old" | "new" }[] = [];
  for (const f of packet.files) {
    if (f.binary) continue;
    if (f.status !== "added") {
      specs.push(`${packet.base_sha}:${f.old_path ?? f.path}`);
      slots.push({ path: f.path, side: "old" });
    }
    if (f.status !== "deleted") {
      specs.push(`${packet.head_sha}:${f.path}`);
      slots.push({ path: f.path, side: "new" });
    }
  }
  const blobs = catFiles(repoPath, specs);
  const sources = new Map<string, { old: string | null; new: string | null }>();
  slots.forEach((s, i) => {
    const entry = sources.get(s.path) ?? { old: null, new: null };
    entry[s.side] = blobs[i] ?? null;
    sources.set(s.path, entry);
  });
  const out: Highlights = new Map();
  for (const [path, src] of sources) {
    const h = highlightFile(path, src);
    if (h !== null) out.set(path, h);
  }
  return out;
}

function build(repoPath: string, baseSha: string, headSha: string, subject: string): Packet {
  const diff = diffRange(repoPath, baseSha, headSha);
  const branch = run(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  return buildPacketFromDiff(diff, { repoPath, branch, baseSha, headSha, subject, now: Date.now() });
}

export interface ResolvedPr {
  repo: string;
  slug: string;
  number: number;
  title: string;
  baseRefName: string;
  headRefName: string;
  baseSha: string;
  headSha: string;
}

/** Fetches the PR refs and pins its head (or the given local head) and the merge-base with its base branch. */
export async function resolvePr(cwd: string, number: string, head?: string): Promise<ResolvedPr> {
  const repo = mainRepo(cwd);
  const pr = await ghPr(repo, number);
  const headRef = `refs/station/pr/${pr.number}/head`;
  const baseRef = `refs/station/pr/${pr.number}/base`;
  await runAsync(repo, [
    "fetch",
    "-q",
    "origin",
    `+refs/pull/${pr.number}/head:${headRef}`,
    `+refs/heads/${pr.baseRefName}:${baseRef}`,
  ]);
  const headSha = (await runAsync(repo, ["rev-parse", "--verify", `${head ?? headRef}^{commit}`])).trim();
  const baseSha = (await runAsync(repo, ["merge-base", baseRef, headSha])).trim();
  return {
    repo,
    slug: repoSlug(repo),
    number: pr.number,
    title: pr.title,
    baseRefName: pr.baseRefName,
    headRefName: pr.headRefName,
    baseSha,
    headSha,
  };
}

export async function fromPr(cwd: string, number: string): Promise<Review> {
  const pr = await resolvePr(cwd, number);
  const { repo, slug, baseSha, headSha } = pr;
  const wt = join(worktreeLayout().stationReviews(repo), `pr-${pr.number}`);
  await ensureWorktree(repo, wt, headSha);
  const packet = build(wt, baseSha, headSha, pr.title);
  return {
    key: `${slug.replace(/\//g, "-")}-pr-${pr.number}`,
    title: `#${pr.number}  ${pr.title}`,
    subtitle: `${slug}  ${pr.headRefName} -> ${pr.baseRefName}`,
    repoPath: wt,
    packet,
    highlights: highlights(wt, packet),
    repo: slug,
    branch: pr.headRefName,
    pr: pr.number,
    cueDir: repo,
    refresh: () => fromPr(repo, number),
  };
}

function refExists(repo: string, ref: string): boolean {
  try {
    run(repo, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function isAncestor(repo: string, ancestor: string, descendant: string): boolean {
  try {
    run(repo, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

export type BaseSource = "config" | "default" | "local" | "broken" | "none";

export interface BranchBase {
  ref: string | null;
  source: BaseSource;
}

/** Repo default base: the first resolving origin/HEAD, origin/main, origin/master, else the local default branch. */
export function defaultBase(repo: string): BranchBase {
  const remotes: string[] = [];
  try {
    remotes.push(run(repo, ["rev-parse", "--abbrev-ref", "origin/HEAD"]).trim());
  } catch {}
  remotes.push("origin/main", "origin/master");
  for (const ref of remotes) {
    if (ref !== "" && ref !== "origin/HEAD" && refExists(repo, `refs/remotes/${ref}`)) return { ref, source: "default" };
  }
  const locals: string[] = [];
  try {
    locals.push(run(repo, ["config", "--get", "init.defaultBranch"]).trim());
  } catch {}
  locals.push("main", "master");
  for (const ref of locals) {
    if (ref !== "" && refExists(repo, `refs/heads/${ref}`)) return { ref, source: "local" };
  }
  return { ref: null, source: "none" };
}

/**
 * Base of a branch: `branch.<name>.base`, preferring `origin/<base>` when it is ahead, else the repo default base.
 * A configured base that does not resolve is reported as broken; a branch is never its own local base.
 */
export function branchBase(repo: string, branch: string | null, fallback?: BranchBase): BranchBase {
  let configured = "";
  if (branch !== null) {
    try {
      configured = run(repo, ["config", "--get", `branch.${branch}.base`]).trim();
    } catch {
      configured = "";
    }
  }
  if (configured !== "") {
    const local = refExists(repo, `refs/heads/${configured}`) ? configured : null;
    const remote = refExists(repo, `refs/remotes/origin/${configured}`) ? `origin/${configured}` : null;
    if (local !== null && remote !== null) {
      const ref = isAncestor(repo, remote, local) ? local : remote;
      return { ref, source: "config" };
    }
    const ref = local ?? remote;
    if (ref !== null) return { ref, source: "config" };
    return { ref: configured, source: "broken" };
  }
  const base = fallback ?? defaultBase(repo);
  if (base.source === "local" && base.ref === branch) return { ref: null, source: "none" };
  return base;
}

export function fromRange(cwd: string, range: string | undefined): Review {
  const repo = topLevel(cwd);
  const branch = run(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  let baseRef: string;
  let headRef: string;
  let baseLabel = "";
  if (range === undefined) {
    headRef = "HEAD";
    const base = branchBase(repo, branch === "HEAD" ? null : branch);
    if (base.source === "broken") {
      throw new Error(`branch.${branch}.base = ${base.ref} does not resolve`);
    }
    if (base.ref === null) {
      throw new Error(`no base for ${branch}: set branch.${branch}.base or push the default branch to origin`);
    }
    baseRef = run(repo, ["merge-base", base.ref, "HEAD"]).trim();
    baseLabel = `  base ${base.ref} (${base.source})`;
  } else {
    const parts = range.split("..");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
      throw new Error(`range must be <base>..<head>, got: ${range}`);
    }
    baseRef = parts[0] as string;
    headRef = parts[1] as string;
  }
  const baseSha = run(repo, ["rev-parse", `${baseRef}^{commit}`]).trim();
  const headSha = run(repo, ["rev-parse", `${headRef}^{commit}`]).trim();
  const subject = run(repo, ["log", "-1", "--format=%s", headSha]).trim();
  const packet = build(repo, baseSha, headSha, subject);
  const slug = repoSlug(repo);
  return {
    key: `${slug.replace(/\//g, "-")}-${baseSha.slice(0, 7)}-${headSha.slice(0, 7)}`,
    title: subject,
    subtitle: `${slug}  ${branch}${baseLabel}  ${baseSha.slice(0, 7)}..${headSha.slice(0, 7)}`,
    repoPath: repo,
    packet,
    highlights: highlights(repo, packet),
    repo: slug,
    branch: branch === "HEAD" ? null : branch,
    pr: null,
    cueDir: repo,
    refresh: async () => fromRange(repo, range),
  };
}

export function fromDemo(): Review {
  const here = dirname(new URL(import.meta.url).pathname);
  const diff = readFileSync(join(here, "..", "..", "..", "demo", "demo.diff"), "utf8");
  const packet = buildPacketFromDiff(diff, {
    repoPath: "/home/pl/nix-config",
    branch: "feat/agent-microvm",
    baseSha: "30a461ee956419b78d326e6466da7f187e8b6a81",
    headSha: "9d8a3972018f35241e0b80180c46c110185d2fd7",
    subject: "nvim: cue C-t and A-a also in insert mode",
    now: Date.now(),
  });
  return {
    key: "demo",
    title: "demo  nvim: cue C-t and A-a also in insert mode",
    subtitle: "palekiwi/nix-config  feat/agent-microvm  30a461e..9d8a397",
    repoPath: packet.repo_path,
    packet,
    highlights: new Map(),
    repo: "palekiwi/nix-config",
    branch: "feat/agent-microvm",
    pr: null,
    cueDir: null,
  };
}
