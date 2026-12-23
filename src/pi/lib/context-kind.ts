import { readFileSync } from "node:fs"
import { join } from "node:path"
import { cueStoreRoot, parseFrontmatterField } from "./store-fields"

/** Kind value that makes a context a project. */
export const PROJECT_KIND = "project"

/** The `kind:` of the context at `address`, or undefined when unset or unreadable. */
export function contextKind(address: string, root: string = cueStoreRoot()): string | undefined {
  try {
    return parseFrontmatterField(readFileSync(join(root, address, "context.md"), "utf8"), "kind")
  } catch {
    return undefined
  }
}

export const isProjectContext = (address: string, root?: string): boolean =>
  contextKind(address, root) === PROJECT_KIND
