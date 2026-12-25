import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addWorktree } from "./add"
import { parseAdd } from "./cli"

const CONTEXT = "acme/app/feature"
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" })
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString())
  return proc.stdout.toString().trim()
}

function config(cwd: string, key: string): string | null {
  const proc = Bun.spawnSync(["git", "-C", cwd, "config", "--get", key], { stdout: "pipe" })
  return proc.exitCode === 0 ? proc.stdout.toString().trim() : null
}

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "cue-worktree-")))
  roots.push(home)
  const env = { HOME: home, CUE_STORE: join(home, "cue"), XDG_CACHE_HOME: join(home, ".cache") }
  mkdirSync(join(home, "cue", CONTEXT), { recursive: true })
  writeFileSync(join(home, "cue", CONTEXT, "context.md"), "---\ntitle: x\n---\n")
  const origin = join(home, "origin.git")
  git(home, "init", "--bare", "-b", "master", origin)
  const seed = join(home, "seed")
  git(home, "clone", "-q", origin, seed)
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@example.invalid"]]) git(seed, "config", k, v)
  writeFileSync(join(seed, "file"), "1")
  git(seed, "add", "file")
  git(seed, "commit", "-qm", "initial")
  git(seed, "push", "-q", "origin", "master")
  const repo = join(home, "code", "acme", "app")
  mkdirSync(join(home, "code", "acme"), { recursive: true })
  git(home, "clone", "-q", origin, repo)
  return { home, env, seed, repo, path: (b: string) => join(home, "worktrees", "acme", "app", b) }
}

describe("cue-worktree add", () => {
  test("cuts a new branch from the base with its own upstream and the context link", () => {
    const { env, repo, path } = setup()
    const result = addWorktree({ repo, branch: "feat/x", context: CONTEXT }, env)
    expect(result).toEqual({ path: path("feat/x"), created: true })
    expect(git(result.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feat/x")
    expect(config(repo, "branch.feat/x.remote")).toBe("origin")
    expect(config(repo, "branch.feat/x.merge")).toBe("refs/heads/feat/x")
    expect(config(repo, "branch.feat/x.base")).toBe("master")
    expect(config(repo, "branch.feat/x.cue-context")).toBe(CONTEXT)
  })

  test("tracks an existing remote branch", () => {
    const { env, seed, repo, path } = setup()
    git(seed, "checkout", "-qb", "feat/remote")
    writeFileSync(join(seed, "file"), "2")
    git(seed, "commit", "-qam", "remote work")
    git(seed, "push", "-q", "origin", "feat/remote")
    const result = addWorktree({ repo, branch: "feat/remote", context: CONTEXT }, env)
    expect(result.path).toBe(path("feat/remote"))
    expect(git(result.path, "log", "-1", "--format=%s")).toBe("remote work")
    expect(git(result.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feat/remote")
  })

  test("reuses an existing worktree and repairs a base-tracking upstream", () => {
    const { env, repo, path } = setup()
    git(repo, "worktree", "add", "-q", "--track", "-b", "feat/old", path("feat/old"), "origin/master")
    const result = addWorktree({ repo, branch: "feat/old", context: CONTEXT }, env)
    expect(result).toEqual({ path: path("feat/old"), created: false })
    expect(config(repo, "branch.feat/old.merge")).toBe("refs/heads/feat/old")
    expect(config(repo, "branch.feat/old.cue-context")).toBe(CONTEXT)
  })

  test("keeps an existing base and refuses a different context link", () => {
    const { env, repo } = setup()
    git(repo, "config", "branch.feat/y.base", "develop")
    git(repo, "config", "branch.feat/y.cue-context", "acme/app/other")
    expect(() => addWorktree({ repo, branch: "feat/y", context: CONTEXT }, env)).toThrow("already linked")
    git(repo, "config", "--unset", "branch.feat/y.cue-context")
    git(repo, "branch", "develop", "master")
    addWorktree({ repo, branch: "feat/y", context: CONTEXT }, env)
    expect(config(repo, "branch.feat/y.base")).toBe("develop")
  })

  test("rejects slugs and unknown contexts", () => {
    const { env, repo } = setup()
    expect(() => addWorktree({ repo, branch: "b", context: "feature" }, env)).toThrow("full context address")
    expect(() => addWorktree({ repo, branch: "b", context: "acme/app/missing" }, env)).toThrow("does not exist")
  })

  test("the CLI requires a branch and a context", () => {
    expect(parseAdd(["feat/x"])).toBeNull()
    expect(parseAdd(["--context", CONTEXT])).toBeNull()
    expect(parseAdd(["feat/x", "--context", CONTEXT, "-C", "/r", "--base", "dev"])).toEqual({
      repo: "/r", branch: "feat/x", context: CONTEXT, base: "dev",
    })
  })
})
