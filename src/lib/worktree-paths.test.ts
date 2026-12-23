import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { worktreeLayout } from "./worktree-paths"

const home = "/home/tester"
const env = { HOME: home }

describe("worktree layout", () => {
  test("mirrors ~/code under ~/worktrees and keeps branch slashes", () => {
    const layout = worktreeLayout(env)
    expect(layout.branchWorktree(`${home}/code/spabreaks/spabreaks`, "feat/x")).toBe(`${home}/worktrees/spabreaks/spabreaks/feat/x`)
    expect(layout.branchWorktree(`${home}/code/palekiwi/nix-config`, "master")).toBe(`${home}/worktrees/palekiwi/nix-config/master`)
  })

  test("refuses a branch worktree for a root outside ~/code", () => {
    const layout = worktreeLayout(env)
    expect(layout.branchWorktree(`${home}/elsewhere/repo`, "feat/x")).toBeNull()
    expect(layout.branchWorktree("/tmp/elsewhere/repo", "feat/x")).toBeNull()
    expect(layout.branchWorktree(`${home}/code`, "feat/x")).toBeNull()
  })

  test("caches live per repository under the cache home, keyed by path outside ~/code", () => {
    const layout = worktreeLayout({ ...env, XDG_CACHE_HOME: "/cache" })
    expect(layout.stationReviews(`${home}/code/palekiwi-labs/cue-platform`)).toBe("/cache/station/palekiwi-labs/cue-platform")
    expect(layout.supervisorRuns(`${home}/code/palekiwi-labs/cue-platform`)).toBe("/cache/cue/runs/palekiwi-labs/cue-platform")
    expect(layout.stationReviews("/tmp/fixture/repo")).toBe("/cache/station/local/tmp/fixture/repo")
    expect(layout.supervisorRuns("/tmp/fixture/repo")).toBe("/cache/cue/runs/local/tmp/fixture/repo")
  })

  test("falls back to ~/.cache without XDG_CACHE_HOME", () => {
    expect(worktreeLayout(env).stationReviews(`${home}/code/a/b`)).toBe(`${home}/.cache/station/a/b`)
  })

  test("recognises tool-owned checkouts of the repository, not its siblings or the directory itself", () => {
    const layout = worktreeLayout({ ...env, XDG_CACHE_HOME: "/cache" })
    const root = `${home}/code/a/b`
    expect(layout.isToolOwned(root, "/cache/station/a/b/pr-7")).toBe(true)
    expect(layout.isToolOwned(root, "/cache/cue/runs/a/b/run-1")).toBe(true)
    expect(layout.isToolOwned(root, "/cache/station/a/b")).toBe(false)
    expect(layout.isToolOwned(root, "/cache/station/a/other/pr-7")).toBe(false)
    expect(layout.isToolOwned(root, `${root}/worktrees/review/pr-7`)).toBe(false)
  })
})
