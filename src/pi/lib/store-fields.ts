import { homedir } from "node:os"
import { join } from "node:path"

/** Root of the cue store: `$CUE_STORE`, else `~/cue`. */
export function cueStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUE_STORE || join(homedir(), "cue")
}

/** A top-level scalar field from a markdown frontmatter block, or undefined. */
export function parseFrontmatterField(text: string, key: string): string | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return undefined
  for (const line of m[1]!.split(/\r?\n/)) {
    if (!line.startsWith(`${key}:`)) continue
    const f = /^[^:]+:\s*(.*?)\s*$/.exec(line)
    if (!f) continue
    const v = f[1]!.replace(/^(['"])(.*)\1$/, "$2")
    return v === "" ? undefined : v
  }
  return undefined
}
