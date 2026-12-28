import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { worktreeLayout } from "../lib/worktree-paths"

export interface AddOptions {
  /** Any directory inside the repository. */
  repo: string
  branch: string
  /** Full canonical context address `<org>/<repo>/<context>`. */
  context: string
  base?: string
}

export interface AddResult {
  path: string
  created: boolean
}

export class AddError extends Error {}

const REMOTE = "origin"

function git(cwd: string, ...args: string[]): { ok: boolean; out: string; err: string } {
  const proc = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" })
  return { ok: proc.exitCode === 0, out: proc.stdout.toString().trim(), err: proc.stderr.toString().trim() }
}

function must(cwd: string, ...args: string[]): string {
  const result = git(cwd, ...args)
  if (!result.ok) throw new AddError(`git ${args.join(" ")}: ${result.err}`)
  return result.out
}

function hasRef(cwd: string, ref: string): boolean {
  return git(cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).ok
}

function config(cwd: string, key: string): string | null {
  const result = git(cwd, "config", "--get", key)
  return result.ok ? result.out : null
}

export function checkContext(context: string, env: NodeJS.ProcessEnv = process.env): void {
  const segments = context.split("/")
  if (segments.length !== 3 || segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new AddError(`--context must be a full context address <org>/<repo>/<context>, got '${context}'`)
  }
  const store = env.CUE_STORE?.trim() || join(env.HOME ?? homedir(), "cue")
  if (!existsSync(join(store, context, "context.md"))) {
    throw new AddError(`context ${context} does not exist in ${store}`)
  }
}

function rootCheckout(repo: string): string {
  const first = must(repo, "worktree", "list", "--porcelain").split("\n")[0]
  if (!first.startsWith("worktree ")) throw new AddError(`cannot find the root checkout of ${repo}`)
  return first.slice("worktree ".length)
}

function existingWorktree(root: string, branch: string): string | null {
  let path: string | null = null
  for (const line of must(root, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) path = line.slice("worktree ".length)
    else if (line === `branch refs/heads/${branch}`) return path
  }
  return null
}

function defaultBase(root: string): string {
  const head = git(root, "symbolic-ref", "--quiet", "--short", `refs/remotes/${REMOTE}/HEAD`)
  if (head.ok && head.out.startsWith(`${REMOTE}/`)) return head.out.slice(REMOTE.length + 1)
  const configured = config(root, "init.defaultBranch")
  for (const name of [configured, "main", "master"]) {
    if (name && (hasRef(root, `refs/heads/${name}`) || hasRef(root, `refs/remotes/${REMOTE}/${name}`))) return name
  }
  throw new AddError("cannot determine the base branch; pass --base")
}

function startPoint(root: string, base: string): string {
  const local = `refs/heads/${base}`
  const remote = `refs/remotes/${REMOTE}/${base}`
  const hasLocal = hasRef(root, local)
  const hasRemote = hasRef(root, remote)
  if (!hasLocal && !hasRemote) throw new AddError(`base ${base} exists neither locally nor on ${REMOTE}`)
  if (!hasRemote) return local
  if (!hasLocal) return remote
  if (git(root, "merge-base", "--is-ancestor", remote, local).ok) return local
  if (git(root, "merge-base", "--is-ancestor", local, remote).ok) return remote
  throw new AddError(`${base} and ${REMOTE}/${base} have diverged; reconcile them or pass --base`)
}

function nestedIn(path: string, top: string): string | null {
  for (let dir = dirname(path); dir.startsWith(top) && dir !== top; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir
  }
  return null
}

function writeConfig(root: string, branch: string, context: string, base: string | null): void {
  must(root, "config", `branch.${branch}.remote`, REMOTE)
  must(root, "config", `branch.${branch}.merge`, `refs/heads/${branch}`)
  if (base !== null) must(root, "config", `branch.${branch}.base`, base)
  must(root, "config", `branch.${branch}.cue-context`, context)
}

export type RepoContextLookup =
  | { status: "absent" }
  | { status: "present"; merge: unknown }
  | { status: "failed"; error: string }

export type CueRunner = (args: string[], env: NodeJS.ProcessEnv) => { exitCode: number | null; stdout: string; stderr: string }

const REPO_CONTEXT = "repo"
const CHECKOUT_SCOPE = "repo"
const MERGE_METHODS = ["direct", "pr"]

function runCue(args: string[], env: NodeJS.ProcessEnv): ReturnType<CueRunner> {
  const proc = Bun.spawnSync(["cue", ...args], { stdout: "pipe", stderr: "pipe", env, timeout: 10_000 })
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() }
}

/** Finds the context named `repo` in the JSON of `cue context list`. */
export function parseRepoContext(json: string): RepoContextLookup {
  const contexts = JSON.parse(json) as { context: string; metadata?: Record<string, unknown> }[]
  const repo = contexts.find((c) => c.context === REPO_CONTEXT)
  if (repo === undefined) return { status: "absent" }
  return { status: "present", merge: repo.metadata?.merge }
}

/** Looks up the `repo` context of the repository at `root`, store-wide and regardless of CUE_ROOT. */
export function lookupRepoContext(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  run: CueRunner = runCue,
): RepoContextLookup {
  const { CUE_ROOT: _, ...cueEnv } = { ...process.env, ...env }
  const args = ["context", "list", "-C", root, "--scope", CHECKOUT_SCOPE, "--no-root", "--archived", "--json"]
  try {
    const result = run(args, cueEnv)
    if (result.exitCode !== 0) return { status: "failed", error: result.stderr.trim() || `exit ${result.exitCode}` }
    return parseRepoContext(result.stdout)
  } catch (error) {
    return { status: "failed", error: String(error) }
  }
}

/** Mirrors `metadata.merge` of the `repo` context into `cue.merge` of the shared git config, for the git hooks. */
export function syncMergeMethod(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
  lookup: typeof lookupRepoContext = lookupRepoContext,
): void {
  const result = lookup(root, env)
  if (result.status === "failed") {
    process.stderr.write(`cue-worktree: cannot read the repo context, keeping cue.merge: ${result.error}\n`)
    return
  }
  const merge = result.status === "present" ? result.merge : undefined
  if (typeof merge === "string" && MERGE_METHODS.includes(merge)) {
    must(root, "config", "--local", "cue.merge", merge)
    return
  }
  if (merge !== undefined) {
    process.stderr.write(`cue-worktree: invalid metadata.merge '${String(merge)}' in the repo context, unsetting cue.merge\n`)
  }
  // The hooks read cue.merge as the declared policy; with none declared in cue, a stale value would enforce a removed one.
  if (git(root, "config", "--local", "--get", "cue.merge").ok) must(root, "config", "--local", "--unset-all", "cue.merge")
}

/** Creates or reuses the worktree of `branch`, linked to `context` and tracking origin/<branch>. */
export function addWorktree(
  options: AddOptions,
  env: NodeJS.ProcessEnv = process.env,
  lookup: typeof lookupRepoContext = lookupRepoContext,
): AddResult {
  const { branch, context } = options
  checkContext(context, env)
  if (!git(options.repo, "check-ref-format", "--branch", branch).ok) throw new AddError(`invalid branch name '${branch}'`)
  const root = rootCheckout(options.repo)
  if (!git(root, "remote", "get-url", REMOTE).ok) throw new AddError(`repository has no '${REMOTE}' remote`)
  const linked = config(root, `branch.${branch}.cue-context`)
  if (linked !== null && linked !== context) {
    throw new AddError(`branch ${branch} is already linked to ${linked}, not ${context}`)
  }

  const fetched = git(root, "fetch", "--quiet", REMOTE)
  if (!fetched.ok) process.stderr.write(`cue-worktree: fetch failed, using local refs: ${fetched.err}\n`)
  must(root, "worktree", "prune")

  const configuredBase = config(root, `branch.${branch}.base`)
  const requested = options.base?.startsWith(`${REMOTE}/`) ? options.base.slice(REMOTE.length + 1) : options.base
  const base = configuredBase ?? requested ?? defaultBase(root)
  const newBase = configuredBase === null ? base : null

  const existing = existingWorktree(root, branch)
  if (existing !== null) {
    writeConfig(root, branch, context, newBase)
    syncMergeMethod(root, env, lookup)
    return { path: existing, created: false }
  }

  const layout = worktreeLayout(env)
  const path = layout.branchWorktree(root, branch)
  if (path === null) throw new AddError(`${root} is not under ~/code; it gets no worktree`)
  if (existsSync(path)) throw new AddError(`${path} already exists but is not a worktree of ${branch}`)
  const top = layout.branchWorktree(root, "")!
  const outer = nestedIn(path, top)
  if (outer !== null) throw new AddError(`${path} would be nested inside the worktree ${outer}`)

  if (hasRef(root, `refs/heads/${branch}`)) {
    must(root, "worktree", "add", path, branch)
  } else if (hasRef(root, `refs/remotes/${REMOTE}/${branch}`)) {
    must(root, "worktree", "add", "--track", "-b", branch, path, `${REMOTE}/${branch}`)
  } else {
    const start = startPoint(root, base)
    must(root, "worktree", "add", "--no-track", "-b", branch, path, start)
  }
  writeConfig(root, branch, context, newBase)
  syncMergeMethod(root, env, lookup)
  return { path, created: true }
}
