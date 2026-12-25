import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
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

function ensureConfig(root: string, branch: string, context: string, base: string | undefined): void {
  must(root, "config", `branch.${branch}.remote`, REMOTE)
  must(root, "config", `branch.${branch}.merge`, `refs/heads/${branch}`)
  if (config(root, `branch.${branch}.base`) === null) {
    must(root, "config", `branch.${branch}.base`, base ?? defaultBase(root))
  }
  must(root, "config", `branch.${branch}.cue-context`, context)
}

/** Creates or reuses the worktree of `branch`, linked to `context` and tracking origin/<branch>. */
export function addWorktree(options: AddOptions, env: NodeJS.ProcessEnv = process.env): AddResult {
  const { branch, context } = options
  checkContext(context, env)
  if (!git(options.repo, "check-ref-format", "--branch", branch).ok) throw new AddError(`invalid branch name '${branch}'`)
  const root = rootCheckout(options.repo)
  if (!git(root, "remote", "get-url", REMOTE).ok) throw new AddError(`repository has no '${REMOTE}' remote`)
  const linked = config(root, `branch.${branch}.cue-context`)
  if (linked !== null && linked !== context) {
    throw new AddError(`branch ${branch} is already linked to ${linked}, not ${context}`)
  }

  const existing = existingWorktree(root, branch)
  if (existing !== null) {
    ensureConfig(root, branch, context, options.base)
    return { path: existing, created: false }
  }

  const path = worktreeLayout(env).branchWorktree(root, branch)
  if (path === null) throw new AddError(`${root} is not under ~/code; it gets no worktree`)
  if (existsSync(path)) throw new AddError(`${path} already exists but is not a worktree of ${branch}`)

  must(root, "fetch", "--quiet", REMOTE)
  if (hasRef(root, `refs/heads/${branch}`)) {
    must(root, "worktree", "add", path, branch)
  } else if (hasRef(root, `refs/remotes/${REMOTE}/${branch}`)) {
    must(root, "worktree", "add", "--track", "-b", branch, path, `${REMOTE}/${branch}`)
  } else {
    const base = options.base ?? config(root, `branch.${branch}.base`) ?? defaultBase(root)
    const start = hasRef(root, `refs/heads/${base}`) ? base : `${REMOTE}/${base}`
    if (!hasRef(root, start)) throw new AddError(`base ${base} exists neither locally nor on ${REMOTE}`)
    must(root, "worktree", "add", "--no-track", "-b", branch, path, start)
    ensureConfig(root, branch, context, base)
    return { path, created: true }
  }
  ensureConfig(root, branch, context, options.base)
  return { path, created: true }
}
