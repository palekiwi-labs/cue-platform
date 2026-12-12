import { realpathSync } from "node:fs"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { resolvePaths } from "./compaction/trigger"
import { currentWorkdir } from "./lib/session-workdir"

const LOCK_ATTEMPTS = 5
const LOCK_RETRY_MS = 200

/**
 * Snapshots the logged context after every successful cue-log call: stages
 * and commits that context's directory only, as `<context address>: <log
 * title>`. Changes elsewhere in the store are left for a manual sweep. A
 * store that is not the top of its own git repo, or has nothing to commit,
 * is left alone. Never pushes. A busy index.lock is retried with backoff;
 * any other failure is a warning, and the next call commits what was missed.
 */
export function registerStoreCommit(pi: ExtensionAPI): void {
  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "cue-log" || event.isError) return
    try {
      const input = event.input as Record<string, unknown>
      const paths = await resolvePaths(pi, input, currentWorkdir(ctx))
      if (!paths) return
      const git = async (...args: string[]) => {
        for (let attempt = 1; ; attempt++) {
          const r = await pi.exec("git", ["--no-optional-locks", "-C", paths.store, ...args], { cwd: currentWorkdir(ctx) })
          if (r.code === 0 || !r.stderr.includes("index.lock") || attempt >= LOCK_ATTEMPTS) return r
          await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS * attempt))
        }
      }
      const top = await git("rev-parse", "--show-toplevel")
      if (top.code !== 0 || top.stdout.trim() !== realpathSync(paths.store)) return
      const dirty = await git("status", "--porcelain", "--", paths.address)
      if (dirty.code !== 0) throw new Error(dirty.stderr.trim() || `git status exit ${dirty.code}`)
      if (dirty.stdout.trim() === "") return
      const title = typeof input.title === "string" ? input.title.split("\n")[0].trim() : ""
      for (const args of [
        ["add", "-A", "--", paths.address],
        ["commit", "-m", `${paths.address}: ${title}`, "--", paths.address],
      ]) {
        const r = await git(...args)
        if (r.code !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} exit ${r.code}`)
      }
    } catch (err) {
      const message = `cue: store not committed: ${(err as Error).message ?? err}`
      if (ctx.hasUI) ctx.ui.notify(message, "warning")
      else console.error(message)
    }
  })
}
