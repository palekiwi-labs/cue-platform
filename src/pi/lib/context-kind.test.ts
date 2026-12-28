import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { contextKind, isProjectContext } from "./context-kind"

test("reads a context's kind from context.md", () => {
  const root = mkdtempSync(join(tmpdir(), "kind-"))
  const put = (slug: string, fm: string) => {
    mkdirSync(join(root, "o/r", slug), { recursive: true })
    writeFileSync(join(root, "o/r", slug, "context.md"), `---\ncreated_at: 1\n${fm}---\nbody\n`)
  }
  put("p", "metadata:\n  kind: project\n")
  put("w", "metadata:\n  kind: work\n")
  put("n", "")
  put("t", "kind: project\n")
  expect(isProjectContext("o/r/p", root)).toBe(true)
  expect(isProjectContext("o/r/w", root)).toBe(false)
  expect(contextKind("o/r/n", root)).toBeUndefined()
  expect(isProjectContext("o/r/t", root)).toBe(false)
  expect(isProjectContext("o/r/missing", root)).toBe(false)
})
