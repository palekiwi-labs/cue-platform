import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerConfig } from "./config"
import { DEFAULT_THRESHOLDS } from "./context-usage"
import { CUE_CONTEXT_TYPE } from "./current-context"
import { SESSION_TASK_TYPE } from "./session-task"
import { resolveThresholds, storedThresholds } from "./session-thresholds"

describe("thresholds by active task kind", () => {
  const root = mkdtempSync(join(tmpdir(), "cue-store-"))
  const writeTask = (name: string, kind: string) => {
    mkdirSync(join(root, "o/r/c/task"), { recursive: true })
    writeFileSync(join(root, "o/r/c/task", `${name}.md`), `---\nkind: ${kind}\n---\n`)
  }

  test("the active task's kind selects the defaults; a session entry wins", () => {
    const prev = process.env.CUE_STORE
    process.env.CUE_STORE = root
    writeTask("b", "build")
    writeTask("d", "design")
    const file = join(root, "cfg.json")
    writeFileSync(file, JSON.stringify({ context: { kinds: { build: { thresholds: { hard: 170_000 } } } } }))
    registerConfig({ on: () => {} } as unknown as ExtensionAPI, () => file)
    const link = { type: "custom", customType: CUE_CONTEXT_TYPE, data: { address: "o/r/c" } }
    const task = (name: string) => ({
      type: "custom",
      customType: SESSION_TASK_TYPE,
      data: { address: `o/r/c/task/${name}.md` },
    })
    const ctx = (branch: unknown[]) => ({ sessionManager: { getBranch: () => branch as never } })
    try {
      const build = resolveThresholds(ctx([link, task("b")]))
      expect(build.source).toEqual({ kind: "task-kind", taskKind: "build" })
      expect(build.thresholds.hard).toBe(170_000)
      expect(resolveThresholds(ctx([link, task("d")])).source).toEqual({ kind: "built-in" })
      expect(resolveThresholds(ctx([link])).source).toEqual({ kind: "built-in" })
      const own = { type: "custom", customType: "cue-thresholds", data: { soft: 2, hard: 3 } }
      const r = resolveThresholds(ctx([link, task("b"), own]))
      expect(r.source).toEqual({ kind: "session" })
      expect(r.defaults.hard).toBe(170_000)
      expect(storedThresholds(undefined, "o/r/c/task/b.md").hard).toBe(170_000)
      expect(storedThresholds(undefined, undefined)).toEqual(DEFAULT_THRESHOLDS)
      expect(storedThresholds({ soft: 2, hard: 3 }, "o/r/c/task/b.md").hard).toBe(3)
    } finally {
      if (prev === undefined) delete process.env.CUE_STORE
      else process.env.CUE_STORE = prev
      writeFileSync(file, "{}")
      registerConfig({ on: () => {} } as unknown as ExtensionAPI, () => file)
    }
  })
})
