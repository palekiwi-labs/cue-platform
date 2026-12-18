import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { cueStoreRoot, parseFrontmatterField } from "./store-fields"

/** The `mode:` field from the frontmatter of a `context.md`, or undefined. */
export function parseContextMode(text: string): string | undefined {
  return parseFrontmatterField(text, "mode")
}

const cache = new Map<string, { mtimeMs: number; mode: string | undefined }>()

/** The `mode:` of the context at `address`; re-read only when its context.md changes. */
export function contextMode(address: string, root: string = cueStoreRoot()): string | undefined {
  const path = join(root, address, "context.md")
  let mtimeMs: number
  try {
    mtimeMs = statSync(path).mtimeMs
  } catch {
    cache.delete(path)
    return undefined
  }
  const hit = cache.get(path)
  if (hit && hit.mtimeMs === mtimeMs) return hit.mode
  let mode: string | undefined
  try {
    mode = parseContextMode(readFileSync(path, "utf8"))
  } catch {
    mode = undefined
  }
  cache.set(path, { mtimeMs, mode })
  return mode
}
