import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BranchEntry } from "./current-context"
import {
  currentProject,
  markProjectContext,
  SESSION_PROJECT_TYPE,
  setSessionProject,
} from "./session-project"

const entry = (project: string): BranchEntry => ({ type: "custom", customType: SESSION_PROJECT_TYPE, data: { project } })

function recorder(branch: BranchEntry[]) {
  return {
    appendEntry(customType: string, data?: unknown) {
      branch.push({ type: "custom", customType, data })
    },
  }
}

test("currentProject takes the newest project entry", () => {
  expect(currentProject([])).toBeUndefined()
  expect(currentProject([entry("o/r/a"), { type: "custom", customType: "other", data: {} }, entry("o/r/b")])).toBe("o/r/b")
  expect(currentProject([entry("o/r/a"), { type: "message" }])).toBe("o/r/a")
})

test("setSessionProject skips an unchanged project", () => {
  const branch: BranchEntry[] = []
  const pi = recorder(branch)
  setSessionProject(pi, branch, "o/r/a")
  setSessionProject(pi, branch, "o/r/a")
  setSessionProject(pi, branch, "o/r/b")
  expect(branch.map((e) => (e.data as { project: string }).project)).toEqual(["o/r/a", "o/r/b"])
})

test("markProjectContext records only project contexts and keeps the mark", () => {
  const root = mkdtempSync(join(tmpdir(), "project-"))
  const put = (slug: string, fm: string) => {
    mkdirSync(join(root, "o/r", slug), { recursive: true })
    writeFileSync(join(root, "o/r", slug, "context.md"), `---\ncreated_at: 1\n${fm}---\nbody\n`)
  }
  put("p", "metadata:\n  kind: project\n")
  put("w", "")
  const branch: BranchEntry[] = []
  const pi = recorder(branch)
  markProjectContext(pi, branch, "o/r/w", root)
  expect(currentProject(branch)).toBeUndefined()
  markProjectContext(pi, branch, "o/r/p", root)
  markProjectContext(pi, branch, "o/r/w", root)
  expect(currentProject(branch)).toBe("o/r/p")
  expect(branch).toHaveLength(1)
})
