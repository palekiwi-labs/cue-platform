import { execFile } from "node:child_process"
import { contextOf, parseList, type StoreArtifact } from "./graph"

const MAX_BUFFER = 64 * 1024 * 1024

function cueList(cwd: string, args: string[]): Promise<string> {
  const env = { ...process.env }
  delete env.CUE_CONTEXT
  return new Promise((resolve) => {
    execFile("cue", ["list", "--json", "--frontmatter", ...args], { cwd, env, maxBuffer: MAX_BUFFER }, (error, stdout) =>
      resolve(error ? "" : stdout),
    )
  })
}

/**
 * Artifacts to build task graphs for `context` from: the whole
 * repository scope of `cwd` when it holds the context, so links from
 * sibling contexts are found, else the context alone.
 */
export async function loadArtifacts(cwd: string, store: string, context: string): Promise<StoreArtifact[]> {
  const scope = parseList(await cueList(cwd, ["--no-root", "--scope", "repo"]), store)
  if (scope.some((a) => contextOf(a.address) === context)) return scope
  return parseList(await cueList(cwd, ["--context", context]), store)
}
