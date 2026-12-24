import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** A cue project: its canonical address, the contexts in its subtree and its checkouts. */
export interface Project {
  address: string;
  subtree: ReadonlySet<string>;
  repos: ProjectRepo[];
}

/** A repository of a project: its `<org>/<repo>` scope and checkout path. */
export interface ProjectRepo {
  slug: string;
  path: string;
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

/** Checkouts of the scopes under `codeDir`, skipping those that do not exist. */
export function projectRepos(scopes: readonly string[], codeDir: string, exists: (path: string) => boolean = existsSync): ProjectRepo[] {
  return scopes.map((slug) => ({ slug, path: join(codeDir, slug) })).filter((r) => exists(r.path));
}

/** The project to use: the explicit flag, else the tmux session name when it is a project. */
export function chooseProject(flag: string | undefined, session: string | null, projects: () => readonly string[]): string | null {
  if (flag !== undefined) return flag;
  if (session === null || !isContextAddress(session)) return null;
  return projects().includes(session) ? session : null;
}

/** Label of a branch's cue-context: the context slug inside the project subtree, else the full address. */
export function contextLabel(context: string | null, subtree: ReadonlySet<string>): string {
  if (context === null) return "-";
  if (subtree.has(context)) return context.split("/").pop() ?? context;
  return context;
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
    parseAddresses(capture("cue", ["context", "list", "--scope", "store", "--filter", "kind=project"])),
  );
  if (address === null) return null;
  const subtree = parseAddresses(capture("cue", ["context", "list", "--root", address, "--scope", "store"]));
  if (!subtree.includes(address)) subtree.push(address);
  return { address, subtree: new Set(subtree), repos: projectRepos(parseScopes(subtree), join(homedir(), "code")) };
}
