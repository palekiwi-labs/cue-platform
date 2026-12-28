import { afterEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addWorktree, lookupRepoContext, parseRepoContext, syncMergeMethod } from "./add"
import { main, parseAdd } from "./cli"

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

  test("worktree failures leave no partial state: base is resolved first", () => {
    const { home, env, repo, path } = setup()
    git(repo, "config", "remote.origin.followRemoteHEAD", "never")
    git(repo, "remote", "set-head", "origin", "--delete")
    git(repo, "branch", "-m", "master", "trunk")
    git(repo, "push", "-q", "origin", "trunk")
    git(join(home, "origin.git"), "symbolic-ref", "HEAD", "refs/heads/trunk")
    git(repo, "push", "-q", "origin", "--delete", "master")
    git(repo, "fetch", "-q", "--prune", "origin")
    git(repo, "branch", "feat/local", "trunk")
    expect(() => addWorktree({ repo, branch: "feat/local", context: CONTEXT }, env)).toThrow("pass --base")
    expect(existsSync(path("feat/local"))).toBe(false)
    expect(config(repo, "branch.feat/local.cue-context")).toBeNull()
    addWorktree({ repo, branch: "feat/local", context: CONTEXT, base: "origin/trunk" }, env)
    expect(config(repo, "branch.feat/local.base")).toBe("trunk")
  })

  test("a local branch without worktree gets its own upstream instead of the base", () => {
    const { env, repo, path } = setup()
    git(repo, "branch", "--track", "feat/l", "origin/master")
    const result = addWorktree({ repo, branch: "feat/l", context: CONTEXT }, env)
    expect(result).toEqual({ path: path("feat/l"), created: true })
    expect(config(repo, "branch.feat/l.merge")).toBe("refs/heads/feat/l")
  })

  test("new branches start from origin/<base>, not a stale local base", () => {
    const { env, seed, repo } = setup()
    writeFileSync(join(seed, "file"), "upstream")
    git(seed, "commit", "-qam", "newer")
    git(seed, "push", "-q", "origin", "master")
    const result = addWorktree({ repo, branch: "feat/fresh", context: CONTEXT }, env)
    expect(git(result.path, "log", "-1", "--format=%s")).toBe("newer")
  })

  test("new branches start from local base when it is ahead of origin", () => {
    const { env, repo } = setup()
    for (const [k, v] of [["user.name", "T"], ["user.email", "t@example.invalid"]]) git(repo, "config", k, v)
    writeFileSync(join(repo, "file"), "local")
    git(repo, "commit", "-qam", "local merge")
    const result = addWorktree({ repo, branch: "feat/ahead", context: CONTEXT }, env)
    expect(git(result.path, "log", "-1", "--format=%s")).toBe("local merge")
  })

  test("refuses when local and origin base have diverged", () => {
    const { env, seed, repo, path } = setup()
    for (const [k, v] of [["user.name", "T"], ["user.email", "t@example.invalid"]]) git(repo, "config", k, v)
    writeFileSync(join(repo, "file"), "local")
    git(repo, "commit", "-qam", "local")
    writeFileSync(join(seed, "file"), "remote")
    git(seed, "commit", "-qam", "remote")
    git(seed, "push", "-q", "origin", "master")
    expect(() => addWorktree({ repo, branch: "feat/div", context: CONTEXT }, env)).toThrow("diverged")
    expect(existsSync(path("feat/div"))).toBe(false)
  })

  test("a worktree whose directory was deleted is recreated, not reused", () => {
    const { env, repo, path } = setup()
    addWorktree({ repo, branch: "feat/gone", context: CONTEXT }, env)
    rmSync(path("feat/gone"), { recursive: true, force: true })
    const result = addWorktree({ repo, branch: "feat/gone", context: CONTEXT }, env)
    expect(result.created).toBe(true)
    expect(existsSync(join(result.path, "file"))).toBe(true)
  })

  test("refuses taken paths, nesting and repos outside ~/code", () => {
    const { home, env, repo, path } = setup()
    mkdirSync(path("feat/taken"), { recursive: true })
    expect(() => addWorktree({ repo, branch: "feat/taken", context: CONTEXT }, env)).toThrow("already exists")
    git(repo, "worktree", "add", "-q", "-b", "feat", path("feat2"))
    git(repo, "worktree", "move", path("feat2"), join(home, "worktrees", "acme", "app", "old"))
    git(repo, "branch", "-m", "feat", "renamed")
    expect(() => addWorktree({ repo, branch: "old/x", context: CONTEXT }, env)).toThrow("nested")
    const outside = join(home, "elsewhere")
    git(home, "clone", "-q", join(home, "origin.git"), outside)
    expect(() => addWorktree({ repo: outside, branch: "feat/o", context: CONTEXT }, env)).toThrow("not under ~/code")
  })

  test("still works from local refs when the fetch fails", () => {
    const { env, repo } = setup()
    git(repo, "remote", "set-url", "origin", "/nonexistent")
    const result = addWorktree({ repo, branch: "feat/offline", context: CONTEXT }, env)
    expect(result.created).toBe(true)
  })

  test("syncs cue.merge from the repo context lookup", () => {
    const { env, repo } = setup()
    const repoContextWith = (merge: unknown) => () => ({ status: "present" as const, merge })
    const absent = () => ({ status: "absent" as const })
    const result = addWorktree({ repo, branch: "feat/m", context: CONTEXT }, env, repoContextWith("direct"))
    expect(git(repo, "config", "--local", "--get", "cue.merge")).toBe("direct")
    expect(config(result.path, "cue.merge")).toBe("direct")
    addWorktree({ repo, branch: "feat/m", context: CONTEXT }, env, repoContextWith("pr"))
    expect(config(repo, "cue.merge")).toBe("pr")
    addWorktree({ repo, branch: "feat/m", context: CONTEXT }, env, () => ({ status: "failed", error: "boom" }))
    expect(config(repo, "cue.merge")).toBe("pr")
    addWorktree({ repo, branch: "feat/m", context: CONTEXT }, env, repoContextWith("squash"))
    expect(config(repo, "cue.merge")).toBeNull()
    syncMergeMethod(repo, env, repoContextWith("pr"))
    addWorktree({ repo, branch: "feat/m", context: CONTEXT }, env, repoContextWith(undefined))
    expect(config(repo, "cue.merge")).toBeNull()
    syncMergeMethod(repo, env, repoContextWith("pr"))
    expect(addWorktree({ repo, branch: "feat/n", context: CONTEXT }, env, absent).created).toBe(true)
    expect(config(repo, "cue.merge")).toBeNull()
  })

  test("lookupRepoContext ignores CUE_ROOT and reports cue failures", () => {
    let seen: { args: string[]; env: NodeJS.ProcessEnv } | null = null
    const result = lookupRepoContext("/r", { CUE_ROOT: "acme/app/feature" }, (args, env) => {
      seen = { args, env }
      return { exitCode: 0, stdout: "[]", stderr: "" }
    })
    expect(result).toEqual({ status: "absent" })
    expect(seen!.args).toContain("--no-root")
    expect(seen!.env.CUE_ROOT).toBeUndefined()
    const failed = lookupRepoContext("/r", {}, () => ({ exitCode: 1, stdout: "", stderr: "store error" }))
    expect(failed).toEqual({ status: "failed", error: "store error" })
    const thrown = lookupRepoContext("/r", {}, () => { throw new Error("ENOENT") })
    expect(thrown.status).toBe("failed")
    expect(lookupRepoContext("/r", {}, () => ({ exitCode: 0, stdout: "not json", stderr: "" })).status).toBe("failed")
  })

  test("parseRepoContext reads cue context list output", () => {
    const listed = (merge?: string) => JSON.stringify([
      { context: "projects", scope: "acme/app", archived_at: null, metadata: { title: "Projects", kind: "project" } },
      { context: "repo", scope: "acme/app", archived_at: null, metadata: { title: "app notes", kind: "reference", ...(merge ? { merge } : {}) } },
    ])
    expect(parseRepoContext(listed("pr"))).toEqual({ status: "present", merge: "pr" })
    expect(parseRepoContext(listed())).toEqual({ status: "present", merge: undefined })
    expect(parseRepoContext(JSON.stringify([{ context: "projects", scope: "acme/app", metadata: {} }]))).toEqual({ status: "absent" })
  })

  test("main exits 2 on usage errors and 1 on refused adds", () => {
    expect(main(["remove", "x"])).toBe(2)
    expect(main(["add", "feat/x"])).toBe(2)
    expect(main(["add", "feat/x", "--context", "slug"])).toBe(1)
  })

  test("the CLI requires a branch and a context", () => {
    expect(parseAdd(["feat/x"])).toBeNull()
    expect(parseAdd(["--context", CONTEXT])).toBeNull()
    expect(parseAdd(["feat/x", "--context", CONTEXT, "-C", "/r", "--base", "dev"])).toEqual({
      repo: "/r", branch: "feat/x", context: CONTEXT, base: "dev",
    })
  })
})
