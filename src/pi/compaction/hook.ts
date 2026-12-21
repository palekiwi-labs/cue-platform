import { spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync } from "node:fs"
import { join } from "node:path"
import { runPipeline, supervisorAgent } from "./pipeline"
import { type ContextPaths, maybeCompact, PIPELINE_LOG, type Spawner } from "./trigger"

/**
 * cue hook for `log_entry_add`: reads the hook payload from stdin and,
 * when the context's live log is above the threshold, starts the
 * compaction pipeline detached so the write never waits for it.
 *
 * Usage: hook <cue hook payload on stdin>
 *        hook run <store> <address> <run-dir>
 */

const CONTEXT = /^[^/.][^/]*\/[^/.][^/]*\/[^/.][^/]*$/

/** Context address of a `log_entry_add` payload, or null for any other event. */
export function payloadContext(payload: unknown): string | null {
  const p = payload as { event?: unknown; address?: unknown }
  if (p?.event !== "log_entry_add" || typeof p.address !== "string") return null
  const context = p.address.split("/").slice(0, 3).join("/")
  return CONTEXT.test(context) ? context : null
}

/** Start `<self> run <store> <address> <run-dir>` detached, output to pipeline.log. */
export function detachedSelf(argv: string[]): Spawner {
  return (paths: ContextPaths, runDir: string) => {
    mkdirSync(runDir, { recursive: true })
    const fd = openSync(join(runDir, PIPELINE_LOG), "a")
    try {
      const child = spawn(argv[0]!, [...argv.slice(1), "run", paths.store, paths.address, runDir], {
        detached: true,
        stdio: ["ignore", fd, fd],
      })
      child.unref()
    } finally {
      closeSync(fd)
    }
  }
}

async function main(): Promise<number> {
  const self = [process.execPath, ...(process.argv[1] && process.argv[1] !== process.execPath ? [process.argv[1]] : [])]
  const rest = process.argv.slice(self.length)
  if (rest[0] === "run") {
    const [store, address, runDir] = rest.slice(1)
    if (!store || !address || !runDir) {
      console.error("usage: hook run <store> <address> <run-dir>")
      return 2
    }
    const outcome = await runPipeline(
      { store, address, runDir },
      { runAgent: (prompt, cwd, address, runDir) => supervisorAgent(prompt, cwd, address, runDir) },
    )
    console.log(`${new Date().toISOString()} compaction ${outcome}`)
    return outcome === "failed" ? 1 : 0
  }
  const store = process.env.CUE_STORE?.trim()
  if (!store) {
    console.error("log-compaction: CUE_STORE is not set")
    return 1
  }
  const context = payloadContext(JSON.parse(await Bun.stdin.text()))
  if (context) maybeCompact({ store, address: context }, detachedSelf(self))
  return 0
}

if (import.meta.main) process.exit(await main())
