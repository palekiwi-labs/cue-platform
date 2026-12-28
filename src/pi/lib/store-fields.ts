import { homedir } from "node:os"
import { join } from "node:path"

/** Root of the cue store: `$CUE_STORE`, else `~/cue`. */
export function cueStoreRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.CUE_STORE || join(homedir(), "cue")
}

/** A scalar `metadata.<key>` from a markdown frontmatter block, or undefined. */
export function parseMetadataField(text: string, key: string): string | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return undefined
  let inMetadata = false
  for (const line of m[1]!.split(/\r?\n/)) {
    if (!/^\s/.test(line)) {
      inMetadata = /^metadata:\s*$/.test(line)
      continue
    }
    if (!inMetadata) continue
    const f = /^\s+([^:\s]+):\s*(.*?)\s*$/.exec(line)
    if (!f || f[1] !== key) continue
    const raw = f[2]!
    let v = raw
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      try {
        v = JSON.parse(raw) as string
      } catch {
        v = raw.slice(1, -1)
      }
    } else if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
      v = raw.slice(1, -1).replace(/''/g, "'")
    }
    return v === "" ? undefined : v
  }
  return undefined
}
