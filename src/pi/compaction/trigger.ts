import { join } from "node:path"
import { liveFiles } from "./log-files"
import { cacheRoot } from "./lock"
import { logDir } from "./prepare"
import { type CompactionLimits, DEFAULT_LIMITS } from "./split"

/**
 * Decides whether a log write starts a compaction: when the context's
 * live log is above the threshold, a spawner starts the pipeline in a
 * fresh run directory.
 */

export const PIPELINE_LOG = "pipeline.log"

export interface ContextPaths {
  store: string
  address: string
}

export type Spawner = (paths: ContextPaths, runDir: string) => void

export function runDirFor(root: string, address: string, now = new Date()): string {
  const id = `${now.toISOString().replace(/[:.]/g, "-")}-${process.pid}`
  return join(root, address, id)
}

/** Spawn a compaction when the live log exceeds the threshold. */
export function maybeCompact(
  paths: ContextPaths,
  spawner: Spawner,
  limits: CompactionLimits = DEFAULT_LIMITS,
  root: string = cacheRoot(),
): string | null {
  if (liveFiles(logDir(paths)).length <= limits.threshold) return null
  const runDir = runDirFor(root, paths.address)
  spawner(paths, runDir)
  return runDir
}
