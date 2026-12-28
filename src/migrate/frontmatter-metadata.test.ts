import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"
import { MigrationError, migrateDocument, migrateStore } from "./frontmatter-metadata"

const fmOf = (text: string) => parse(/^---\n([\s\S]*?)\n---/.exec(text)![1]!)

describe("migrateDocument", () => {
  test("moves scalars under metadata as strings and keeps the body", () => {
    const body = "## Goal\n\n---\nnot frontmatter\n"
    const r = migrateDocument(`---\ntitle: T\nstatus: open\ncreated_at: 5\nparent: a/b/c\nexit_code: 0\ndone: true\n---\n${body}`)
    expect(r.changed).toBe(true)
    expect(r.text.endsWith(`---\n${body}`)).toBe(true)
    expect(fmOf(r.text)).toEqual({
      created_at: 5, parent: "a/b/c",
      metadata: { title: "T", status: "open", exit_code: "0", done: "true" },
    })
  })

  test("moves lists and maps unchanged", () => {
    const r = migrateDocument("---\nbranch:\n- a\n- b\ndepends: []\nextra:\n  k: v\nrefs:\n- x/y/z\n---\n")
    const fm = fmOf(r.text)
    expect(fm.refs).toEqual(["x/y/z"])
    expect(fm.metadata).toEqual({ branch: ["a", "b"], depends: [], extra: { k: "v" } })
  })

  test("keeps block scalars and existing metadata", () => {
    const r = migrateDocument("---\ndescription: |-\n  line one\n  kind: no\nmetadata:\n  kind: build\n---\nbody")
    expect(fmOf(r.text).metadata).toEqual({ kind: "build", description: "line one\nkind: no" })
    expect(r.text.endsWith("\n---\nbody")).toBe(true)
  })

  test("leaves migrated and frontmatter-less documents untouched", () => {
    const done = "---\ncreated_at: 1\nmetadata:\n  status: open\n---\nbody\n"
    expect(migrateDocument(done)).toEqual({ text: done, changed: false })
    expect(migrateDocument("just text\n")).toEqual({ text: "just text\n", changed: false })
  })

  test("refuses non-map metadata and frontmatter", () => {
    expect(() => migrateDocument("---\nmetadata: x\nstatus: open\n---\n")).toThrow(MigrationError)
    expect(() => migrateDocument("---\nmetadata:\n- a\n---\n")).toThrow(MigrationError)
    expect(() => migrateDocument("---\n- a\n---\n")).toThrow(MigrationError)
  })

  test("refuses a key set differently at top level and in metadata", () => {
    expect(() => migrateDocument("---\nstatus: open\nmetadata:\n  status: closed\n---\n")).toThrow(MigrationError)
    expect(migrateDocument("---\nstatus: open\nmetadata:\n  status: open\n---\n").changed).toBe(true)
  })
})

describe("migrateStore", () => {
  test("migrates artifacts, skips non-artifact dirs and reports errors without writing them", () => {
    const root = mkdtempSync(join(tmpdir(), "migrate-test-"))
    const ctx = join(root, "o/r/c")
    for (const d of ["task", "tmp", "review"]) mkdirSync(join(ctx, d), { recursive: true })
    writeFileSync(join(ctx, "context.md"), "---\nkind: project\n---\n")
    writeFileSync(join(ctx, "task/t.md"), "---\nstatus: open\n---\n")
    writeFileSync(join(ctx, "task/bad.md"), "---\nmetadata: 1\nstatus: open\n---\n")
    writeFileSync(join(ctx, "tmp/x.md"), "---\nstatus: open\n---\n")
    const report = migrateStore(root)
    expect(report.scanned).toBe(3)
    expect(report.migrated).toBe(2)
    expect(report.errors.map((e) => e.file)).toEqual(["o/r/c/task/bad.md"])
    expect(readFileSync(join(ctx, "task/bad.md"), "utf8")).toBe("---\nmetadata: 1\nstatus: open\n---\n")
    expect(readFileSync(join(ctx, "tmp/x.md"), "utf8")).toBe("---\nstatus: open\n---\n")
  })
})

describe("status rename", () => {
  test("renames a legacy top-level status while moving it", () => {
    expect(fmOf(migrateDocument("---\nstatus: in-progress\n---\n").text).metadata).toEqual({ status: "wip" })
    expect(fmOf(migrateDocument("---\nstatus: complete\n---\n").text).metadata).toEqual({ status: "done" })
  })

  test("renames a status already under metadata", () => {
    const r = migrateDocument("---\ncreated_at: 1\nmetadata:\n  status: complete\n  kind: build\n---\nbody\n")
    expect(r.changed).toBe(true)
    expect(fmOf(r.text)).toEqual({ created_at: 1, metadata: { status: "done", kind: "build" } })
    expect(r.text.endsWith("\n---\nbody\n")).toBe(true)
  })

  test("leaves open, closed, new names and other keys alone", () => {
    for (const s of ["open", "closed", "wip", "done"]) {
      const doc = `---\nmetadata:\n  status: ${s}\n---\n`
      expect(migrateDocument(doc)).toEqual({ text: doc, changed: false })
    }
    expect(fmOf(migrateDocument("---\noutcome: complete\n---\n").text).metadata).toEqual({ outcome: "complete" })
  })

  test("compares renamed values when a status is set at both levels", () => {
    expect(fmOf(migrateDocument("---\nstatus: complete\nmetadata:\n  status: done\n---\n").text).metadata).toEqual({ status: "done" })
  })
})
