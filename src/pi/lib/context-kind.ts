import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cueStoreRoot, parseMetadataField } from "./store-fields"

/** Kind value that makes a context a project. */
export const PROJECT_KIND = "project"

/** The `metadata.kind` of the context at `address`, or undefined when unset or unreadable. */
export function contextKind(address: string, root: string = cueStoreRoot()): string | undefined {
  try {
    return parseMetadataField(readFileSync(join(root, address, "context.md"), "utf8"), "kind")
  } catch {
    return undefined
  }
}

export const isProjectContext = (address: string, root?: string): boolean =>
  contextKind(address, root) === PROJECT_KIND
