import { homedir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"
import { meta } from "./metadata"

/** Root of the cue store: `$CUE_STORE`, else `~/cue`. */
export function cueStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUE_STORE || join(homedir(), "cue")
}

/** A string `metadata.<key>` from a markdown frontmatter block, or undefined. */
export function parseMetadataField(text: string, key: string): string | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return undefined
  let fm: unknown
  try {
    fm = parse(m[1]!)
  } catch {
    return undefined
  }
  return meta(fm, key)
}
