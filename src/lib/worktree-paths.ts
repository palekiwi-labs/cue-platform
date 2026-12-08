import { existsSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, relative, sep } from "node:path"

export interface WorktreeLayout {
  /** Branch worktree of the repository rooted at `root`; null when the root is not under ~/code. */
  branchWorktree(root: string, branch: string): string | null
  /** Station's review snapshot directory for the repository rooted at `root`. */
  stationReviews(root: string): string
  /** Supervisor run checkout directory for the repository rooted at `root`. */
  supervisorRuns(root: string): string
  /** Whether `path` is inside a tool-owned checkout directory of the repository rooted at `root`. */
  isToolOwned(root: string, path: string): boolean
}

/** ~/worktrees mirrors ~/code; repositories kept elsewhere get cache paths keyed by their absolute path. */
export function worktreeLayout(env: NodeJS.ProcessEnv = process.env): WorktreeLayout {
  const home = env.HOME ?? homedir()
  const cache = canonical(env.XDG_CACHE_HOME?.trim() || join(home, ".cache"))
  const mirror = (root: string): string | null => {
    const rel = relative(join(home, "code"), root)
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
    return rel
  }
  const cacheKey = (root: string): string => mirror(root) ?? join("local", root)
  return {
    branchWorktree: (root, branch) => {
      const rel = mirror(root)
      return rel === null ? null : join(home, "worktrees", rel, branch)
    },
    stationReviews: (root) => join(cache, "station", cacheKey(root)),
    supervisorRuns: (root) => join(cache, "cue", "runs", cacheKey(root)),
    isToolOwned: (root, path) =>
      [join(cache, "station", cacheKey(root)), join(cache, "cue", "runs", cacheKey(root))].some((dir) => within(dir, path)),
  }
}

function within(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function canonical(dir: string): string {
  return existsSync(dir) ? realpathSync(dir) : dir
}
