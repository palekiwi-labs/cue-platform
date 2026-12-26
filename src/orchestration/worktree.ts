import { execFileSync } from "node:child_process"
import { existsSync, realpathSync, statSync } from "node:fs"

export class WorktreeInvalid extends Error {}

function git(dir: string, args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
}

/** Resolves the root of an existing git worktree and its checked-out branch. */
export function resolveWorktree(dir: string): { path: string; branch: string } {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new WorktreeInvalid(`worktree ${dir} does not exist`)
  const path = realpathSync(dir)
  let top: string
  try {
    top = git(path, ["rev-parse", "--show-toplevel"])
  } catch {
    throw new WorktreeInvalid(`${dir} is not a git worktree`)
  }
  if (realpathSync(top) !== path) throw new WorktreeInvalid(`${dir} is not the root of a git worktree (root: ${top})`)
  const branch = git(path, ["branch", "--show-current"])
  if (!branch) throw new WorktreeInvalid(`worktree ${dir} has no branch checked out`)
  return { path, branch }
}
