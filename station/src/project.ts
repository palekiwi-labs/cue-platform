import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** A cue project: its canonical address and the contexts in its subtree. */
export interface Project {
  address: string;
  subtree: ReadonlySet<string>;
}

/** Branch name to the cue context it is linked to (`branch.<name>.cue-context`). */
export type BranchLinks = ReadonlyMap<string, string>;

/** A repository checkout: its `<org>/<repo>` slug and path. */
export interface Checkout {
  slug: string;
  path: string;
}

/** A repository of a project with the branch links read while discovering it. */
export interface ProjectRepo extends Checkout {
  links: BranchLinks;
}

/** Filesystem and git access used by repository discovery. */
export interface DiscoverDeps {
  listDirs: (dir: string) => string[];
  isCheckout: (path: string) => boolean;
  readLinks: (path: string) => Promise<BranchLinks>;
  realpath: (path: string) => string;
}

/** True when `name` has the three-segment shape of a canonical context address. */
export function isContextAddress(name: string): boolean {
  const parts = name.split("/");
  return parts.length === 3 && parts.every((p) => p !== "");
}

/** Non-empty trimmed lines of a cue listing. */
export function parseAddresses(listing: string): string[] {
  return listing.split("\n").map((l) => l.trim()).filter((l) => l !== "");
}

/** Unique `<org>/<repo>` scopes of context addresses, in first-seen order. */
export function parseScopes(addresses: readonly string[]): string[] {
  const scopes: string[] = [];
  for (const address of addresses) {
    const parts = address.split("/");
    if (parts.length < 3) continue;
    const scope = `${parts[0]}/${parts[1]}`;
    if (!scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

/** Branch links in the output of `git config --get-regexp '^branch\..*\.cue-context$'`. */
export function parseBranchLinks(output: string): Map<string, string> {
  const links = new Map<string, string>();
  for (const line of output.split("\n")) {
    const m = line.match(/^branch\.(.+)\.cue-context\s+(.+)$/);
    if (m?.[1] !== undefined && m[2] !== undefined) links.set(m[1], m[2].trim());
  }
  return links;
}

/** Root checkouts at `<codeDir>/<org>/<repo>`, skipping directories without `.git`. */
export function scanCheckouts(codeDir: string, deps: Pick<DiscoverDeps, "listDirs" | "isCheckout">): Checkout[] {
  const found: Checkout[] = [];
  for (const org of deps.listDirs(codeDir)) {
    for (const repo of deps.listDirs(join(codeDir, org))) {
      const path = join(codeDir, org, repo);
      if (deps.isCheckout(path)) found.push({ slug: `${org}/${repo}`, path });
    }
  }
  return found;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, f: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Repositories of the project: checkouts under `codeDir` plus `extra`, kept when their
 * scope has a context in the subtree or one of their branches is linked into it.
 */
export async function discoverRepos(
  subtree: ReadonlySet<string>,
  codeDir: string,
  extra: readonly Checkout[],
  deps: DiscoverDeps,
): Promise<ProjectRepo[]> {
  const scopes = new Set(parseScopes([...subtree]).map((s) => s.toLowerCase()));
  const candidates: Checkout[] = [];
  const seen = new Set<string>();
  for (const c of [...scanCheckouts(codeDir, deps), ...extra]) {
    const real = deps.realpath(c.path);
    if (seen.has(real)) continue;
    seen.add(real);
    candidates.push(c);
  }
  const repos = await mapLimit(candidates, 8, async (c): Promise<ProjectRepo> => {
    let links: BranchLinks;
    try {
      links = await deps.readLinks(c.path);
    } catch {
      links = new Map();
    }
    return { ...c, links };
  });
  return repos.filter((r) => scopes.has(r.slug.toLowerCase()) || [...r.links.values()].some((ctx) => subtree.has(ctx)));
}

/**
 * Branch links of a checkout; a repository without links or a non-repository has none.
 * Any other git failure rejects.
 */
export function readLinks(path: string): Promise<BranchLinks> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", path, "config", "--get-regexp", "^branch\\..*\\.cue-context$"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(parseBranchLinks(out));
      else if (code === 1 || code === 128) resolve(new Map());
      else reject(new Error(`git config failed in ${path}`));
    });
  });
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

/** True when `path` holds `.git`, as a directory or as a file. */
export function isCheckout(path: string): boolean {
  return existsSync(join(path, ".git"));
}

function realpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

const fsDeps: DiscoverDeps = { listDirs, isCheckout, readLinks, realpath };

/** Repositories of the project under `codeDir` (default `~/code`), plus `current` when it lives elsewhere. */
export function projectRepos(
  project: Project,
  current: Checkout | null,
  codeDir: string = join(homedir(), "code"),
  deps: DiscoverDeps = fsDeps,
): Promise<ProjectRepo[]> {
  return discoverRepos(project.subtree, codeDir, current === null ? [] : [current], deps);
}

/** The project to use: the explicit flag, else the tmux session name when it is a project. */
export function chooseProject(flag: string | undefined, session: string | null, projects: () => readonly string[]): string | null {
  if (flag !== undefined) return flag;
  if (session === null || !isContextAddress(session)) return null;
  return projects().includes(session) ? session : null;
}

function capture(cmd: string, args: string[]): string {
  const res = spawnSync(cmd, args, { encoding: "utf8" });
  if (res.status !== 0) throw new Error((res.stderr || res.error?.message || `${cmd} failed`).trim());
  return res.stdout;
}

function tmuxSession(env: NodeJS.ProcessEnv): string | null {
  if (env.TMUX === undefined || env.TMUX === "") return null;
  try {
    return capture("tmux", ["display-message", "-p", "#S"]).trim();
  } catch {
    return null;
  }
}

/** Detects the project from `--project` or the tmux session and loads its subtree and repositories. */
export function detectProject(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): Project | null {
  const address = chooseProject(flag, tmuxSession(env), () =>
    parseAddresses(capture("cue", ["context", "list", "--scope", "store", "--filter", "metadata.kind=project"])),
  );
  if (address === null) return null;
  const subtree = parseAddresses(capture("cue", ["context", "list", "--root", address, "--scope", "store"]));
  if (!subtree.includes(address)) subtree.push(address);
  return { address, subtree: new Set(subtree) };
}
