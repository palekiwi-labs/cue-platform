import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { worktreeLayout } from "../../src/lib/worktree-paths.js";
import { storeRoot } from "./findings.js";
import { runAsync, spawnAsync } from "./git.js";
import { ensureContext, slugify } from "./round.js";
import { ensureWorktree } from "./source.js";

export type SourceKind = "pr" | "branch" | "linked";

/** A context the PR tabs read review artifacts from. */
export interface ReviewSource {
  context: string;
  kind: SourceKind;
}

export interface RunEntry {
  address: string;
  runId: string;
  head: string;
  state: string;
  verified: boolean;
  source: ReviewSource;
}

export function prContext(repoSlug: string, pr: number): string {
  return `${repoSlug}/review-pr-${pr}`;
}

const ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The context address of a context or artifact address, else null. */
export function contextOf(address: string): string | null {
  const ctx = address.split("/").slice(0, 3).join("/");
  return ADDRESS.test(ctx) ? ctx : null;
}

/** The refs of a context, read from the frontmatter of its context.md. */
export function contextRefs(context: string, store = storeRoot()): string[] {
  const path = join(store, context, "context.md");
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  if (lines[0] !== "---") return [];
  const out: string[] = [];
  let inRefs = false;
  for (const line of lines.slice(1)) {
    if (line === "---") break;
    if (inRefs) {
      const item = line.match(/^\s*-\s+(.+?)\s*$/);
      if (item !== null) {
        out.push(item[1]!.replace(/^(["'])(.*)\1$/, "$2"));
        continue;
      }
      inRefs = false;
    }
    if (/^refs:\s*$/.test(line)) inRefs = true;
  }
  return out;
}

/**
 * The contexts holding reviews for a PR: review-pr-N, the head branch's
 * default review context, then every context review-pr-N refs.
 */
export function reviewSources(repoSlug: string, pr: number, branch: string | null, store = storeRoot()): ReviewSource[] {
  const own = prContext(repoSlug, pr);
  const out: ReviewSource[] = [{ context: own, kind: "pr" }];
  const seen = new Set([own]);
  const add = (context: string | null, kind: SourceKind): void => {
    if (context === null || seen.has(context)) return;
    seen.add(context);
    out.push({ context, kind });
  };
  if (branch !== null && slugify(branch) !== "") add(`${repoSlug}/review-${slugify(branch)}`, "branch");
  for (const ref of contextRefs(own, store)) add(contextOf(ref), "linked");
  return out;
}

export function listRuns(sources: ReviewSource[], store = storeRoot()): RunEntry[] {
  const out: RunEntry[] = [];
  for (const source of sources) {
    const base = `${source.context}/review/runs`;
    const dir = join(store, base);
    if (!existsSync(dir)) continue;
    for (const runId of readdirSync(dir).sort().reverse()) {
      const runPath = join(dir, runId, "run.json");
      if (!existsSync(runPath)) continue;
      let meta: Record<string, unknown> = {};
      try {
        meta = JSON.parse(readFileSync(runPath, "utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }
      const verified = readdirSync(join(dir, runId)).some((n) => /^verifiers-.+\.json$/.test(n));
      out.push({
        address: `${base}/${runId}`,
        runId,
        head: typeof meta.head === "string" ? meta.head : "",
        state: typeof meta.state === "string" ? meta.state : "unknown",
        verified,
        source,
      });
    }
  }
  return out;
}

/** Adds `target` to the refs of review-pr-N, creating the context when missing. */
export async function linkContext(dir: string, pr: number, target: string): Promise<void> {
  const address = await ensureContext(dir, `review-pr-${pr}`, `Review PR #${pr}`);
  await spawnAsync("cue", ["update", address, "--add-ref", target], dir);
}

export function findingsWorktreePath(repo: string, pr: number): string {
  return join(worktreeLayout().stationReviews(repo), `pr-${pr}-findings`);
}

export async function findingsWorktree(repo: string, pr: number, head: string): Promise<string> {
  const path = findingsWorktreePath(repo, pr);
  if (existsSync(path)) {
    const current = (await runAsync(path, ["rev-parse", "HEAD"])).trim();
    if (current === head) return path;
    if ((await runAsync(path, ["status", "--porcelain"])).trim() !== "") {
      throw new Error(`findings worktree has uncommitted changes, not moving it to ${head.slice(0, 10)}: ${path}`);
    }
  }
  await ensureWorktree(repo, path, head);
  return path;
}
