import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseTaskKind, taskKind } from "./task-kind"

describe("parseTaskKind", () => {
  test("reads a known kind from frontmatter metadata only", () => {
    expect(parseTaskKind("---\ncreated_at: 1\nmetadata:\n  status: open\n  kind: design\n---\nbody")).toBe("design")
    expect(parseTaskKind("---\nmetadata:\n  kind: 'learn'\n---\n")).toBe("learn")
    expect(parseTaskKind("---\nmetadata:\n  kind: \"review\"\n---\n")).toBe("review")
    expect(parseTaskKind("---\nkind: build\n---\n")).toBeUndefined()
    expect(parseTaskKind("---\ncreated_at: 1\n---\nkind: build")).toBeUndefined()
  })

  test("ignores values outside the kinds", () => {
    expect(parseTaskKind("---\nmetadata:\n  kind: coord\n---\n")).toBeUndefined()
    expect(parseTaskKind("---\nmetadata:\n  kind:\n---\n")).toBeUndefined()
  })

  test("does not match keys that only start with kind", () => {
    expect(parseTaskKind("---\nmetadata:\n  kinds: build\n---\n")).toBeUndefined()
  })
})

describe("taskKind", () => {
  test("reads the task file and re-reads it when it changes", () => {
    const root = mkdtempSync(join(tmpdir(), "cue-store-"))
    mkdirSync(join(root, "o/r/c/task"), { recursive: true })
    const path = join(root, "o/r/c/task/t.md")
    writeFileSync(path, "---\nmetadata:\n  kind: build\n---\n")
    expect(taskKind("o/r/c/task/t.md", root)).toBe("build")
    writeFileSync(path, "---\nmetadata:\n  kind: review\n---\n")
    const later = new Date(Date.now() + 5000)
    utimesSync(path, later, later)
    expect(taskKind("o/r/c/task/t.md", root)).toBe("review")
    expect(taskKind("o/r/c/task/missing.md", root)).toBeUndefined()
  })
})
