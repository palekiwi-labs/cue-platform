import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"
import { parse, stringify } from "yaml"

/** Top-level keys cue manages; every other key belongs under `metadata`. */
export const TOP_LEVEL_KEYS = new Set(["created_at", "updated_at", "archived_at", "parent", "refs", "metadata"])

/** Directories of a context that hold no markdown artifacts with frontmatter. */
const NON_ARTIFACT_DIRS = new Set(["tmp", "log", "bin", "review"])

/** Statuses renamed with the move to metadata. */
export const STATUS_RENAMES: Readonly<Record<string, string>> = { "in-progress": "wip", complete: "done" }

const renameStatus = (v: unknown): unknown => (typeof v === "string" ? (STATUS_RENAMES[v] ?? v) : v)

export class MigrationError extends Error {}

export type Migration = { text: string; changed: boolean }

const isMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)

/**
 * Move misplaced top-level keys of a markdown document under `metadata`.
 * Numbers and booleans become strings; every other value, lists included,
 * moves unchanged, except that statuses in-progress and complete become
 * wip and done. The body is kept byte for byte.
 */
export function migrateDocument(text: string): Migration {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text)
  if (!m) return { text, changed: false }
  let fm: unknown
  try {
    fm = parse(m[1]!)
  } catch (e) {
    throw new MigrationError(`frontmatter is not valid YAML: ${(e as Error).message}`)
  }
  if (fm === null || fm === undefined) return { text, changed: false }
  if (!isMap(fm)) throw new MigrationError("frontmatter is not a map")
  if ("metadata" in fm && !isMap(fm.metadata)) throw new MigrationError("metadata is not a map")
  const misplaced = Object.keys(fm).filter((k) => !TOP_LEVEL_KEYS.has(k))
  const current = fm.metadata as Record<string, unknown> | undefined
  const renamed = current !== undefined && renameStatus(current.status) !== current.status
  if (misplaced.length === 0 && !renamed) return { text, changed: false }

  const metadata: Record<string, unknown> = { ...(current ?? {}) }
  if ("status" in metadata) metadata.status = renameStatus(metadata.status)
  for (const k of misplaced) {
    const v = fm[k]
    let value = typeof v === "number" || typeof v === "boolean" ? String(v) : v
    if (k === "status") value = renameStatus(value)
    if (k in metadata && JSON.stringify(metadata[k]) !== JSON.stringify(value)) {
      throw new MigrationError(`${k} is set both at top level and in metadata`)
    }
    metadata[k] = value
  }
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(fm)) if (TOP_LEVEL_KEYS.has(k) && k !== "metadata") out[k] = fm[k]
  out.metadata = metadata
  const block = stringify(out, { lineWidth: 0 }).replace(/\n$/, "")
  return { text: `---\n${block}\n---${m[2]}${text.slice(m[0].length)}`, changed: true }
}

/** Markdown files of a store, skipping dot entries and non-artifact context dirs. */
export function* storeMarkdownFiles(dir: string): Generator<string> {
  const names = readdirSync(dir)
  const isContext = names.includes("context.md")
  for (const name of names) {
    if (name.startsWith(".")) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (isContext && NON_ARTIFACT_DIRS.has(name)) continue
      yield* storeMarkdownFiles(p)
    } else if (st.isFile() && name.endsWith(".md")) yield p
  }
}

export interface StoreReport {
  scanned: number
  migrated: number
  errors: { file: string; message: string }[]
}

/** Migrate every markdown file under root in place; files with errors are left untouched. */
export function migrateStore(root: string): StoreReport {
  const report: StoreReport = { scanned: 0, migrated: 0, errors: [] }
  for (const file of storeMarkdownFiles(root)) {
    report.scanned++
    let r: Migration
    try {
      r = migrateDocument(readFileSync(file, "utf8"))
    } catch (e) {
      report.errors.push({ file: relative(root, file), message: (e as Error).message })
      continue
    }
    if (!r.changed) continue
    const tmp = `${file}.migrate-tmp`
    writeFileSync(tmp, r.text)
    renameSync(tmp, file)
    report.migrated++
  }
  return report
}
