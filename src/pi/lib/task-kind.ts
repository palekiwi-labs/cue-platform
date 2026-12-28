import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { cueStoreRoot, parseMetadataField } from "./store-fields"

/** The kinds of work a task can be; they select the session's mode skill. */
export const TASK_KINDS = ["research", "design", "build", "review", "learn"] as const

export type TaskKind = (typeof TASK_KINDS)[number]

/** The task's `metadata.kind` when it is one of TASK_KINDS, else undefined. */
export function parseTaskKind(text: string): TaskKind | undefined {
  const value = parseMetadataField(text, "kind")
  return (TASK_KINDS as readonly string[]).includes(value ?? "") ? (value as TaskKind) : undefined
}

const cache = new Map<string, { mtimeMs: number; kind: TaskKind | undefined }>()

/** The kind of the task at `address`; re-read only when its file changes. */
export function taskKind(address: string, root: string = cueStoreRoot()): TaskKind | undefined {
  const path = join(root, address)
  let mtimeMs: number
  try {
    mtimeMs = statSync(path).mtimeMs
  } catch {
    cache.delete(path)
    return undefined
  }
  const hit = cache.get(path)
  if (hit && hit.mtimeMs === mtimeMs) return hit.kind
  let kind: TaskKind | undefined
  try {
    kind = parseTaskKind(readFileSync(path, "utf8"))
  } catch {
    kind = undefined
  }
  cache.set(path, { mtimeMs, kind })
  return kind
}
