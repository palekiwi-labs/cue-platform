import { describe, expect, test } from "bun:test"
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildSkillBlock,
  injectedSkillNames,
  findSkill,
  registerCueSkillInjection,
  sessionState,
} from "./skill-injection"
import { CUE_CONTEXT_TYPE } from "./lib/current-context"
import { SESSION_TASK_TYPE } from "./lib/session-task"

type Handler = (event: any, ctx: any) => Promise<any>

function setup(statusCode = 0, branch: unknown[] = []) {
  let handler: Handler | undefined
  const notes: string[] = []
  const pi = {
    on: (name: string, h: Handler) => {
      if (name === "before_agent_start") handler = h
    },
    exec: async () => ({
      stdout: statusCode === 0 ? "active context: demo\n  kind: work\n" : "",
      stderr: statusCode === 0 ? "" : "Error: no context",
      code: statusCode,
      killed: false,
    }),
  } as unknown as ExtensionAPI
  registerCueSkillInjection(pi)
  const ctx = {
    cwd: "/work",
    hasUI: true,
    ui: { notify: (m: string) => notes.push(m) },
    sessionManager: { getBranch: () => branch },
  }
  return { run: (event: any) => handler!(event, ctx), notes }
}

function skillFile(content: string, name = "cue"): Skill {
  const dir = mkdtempSync(join(tmpdir(), "cue-skill-"))
  const filePath = join(dir, "SKILL.md")
  writeFileSync(filePath, content)
  return { name, filePath, baseDir: dir } as unknown as Skill
}

const SKILL = "---\nname: cue\ndescription: d\n---\n\n# cue\n\nFull body line.\n"
const PLATFORM = "---\nname: cue-platform\ndescription: p\n---\n\n# platform\n\nProcedure line.\n"
const both = () => [skillFile(PLATFORM, "cue-platform"), skillFile(SKILL)]

describe("buildSkillBlock", () => {
  test("wraps each skill in order and appends the state", () => {
    const b = buildSkillBlock(
      [
        { name: "cue", body: "# cue\nbody", path: "/s/cue/SKILL.md" },
        { name: "cue-platform", body: "# p\nsteps", path: "/s/p/SKILL.md" },
      ],
      "active: x",
    )
    expect(b).toContain('<cue-skill path="/s/cue/SKILL.md">')
    expect(b).toContain("# cue\nbody\n</cue-skill>")
    expect(b).toContain("# p\nsteps\n</cue-platform-skill>")
    expect(b.indexOf("<cue-skill")).toBeLessThan(b.indexOf("<cue-platform-skill"))
    expect(b.endsWith("<cue-session-state>\nactive: x\n</cue-session-state>")).toBe(true)
  })

  test("explains an unresolved context", () => {
    expect(sessionState(null, undefined)).toContain("no active context")
  })
})

describe("sessionState", () => {
  test("gives only the task address when a task is active", () => {
    expect(sessionState("active context: x", "o/r/c/task/t.md")).toBe(
      "active task: o/r/c/task/t.md",
    )
  })

  test("adds the task kind when the task has one", () => {
    expect(sessionState(null, "o/r/c/task/t.md", "design")).toBe(
      "active task: o/r/c/task/t.md\ntask kind: design",
    )
  })

  test("appends active task: none to the context status", () => {
    expect(sessionState("active context: x", undefined)).toBe(
      "active context: x\nactive task: none",
    )
  })
})

describe("findSkill", () => {
  test("matches by name only", () => {
    const skills = [{ name: "cue-design" }, { name: "cue" }] as Skill[]
    expect(findSkill(skills, "cue")?.name).toBe("cue")
    expect(findSkill(skills, "cue-platform")).toBeUndefined()
    expect(findSkill(undefined, "cue")).toBeUndefined()
  })
})

describe("before_agent_start injection", () => {
  test("appends cue then cue-platform without frontmatter", async () => {
    const { run, notes } = setup()
    const out = await run({
      systemPrompt: "BASE",
      systemPromptOptions: { skills: both() },
    })
    expect(out.systemPrompt.startsWith("BASE\n\n<cue-skill")).toBe(true)
    expect(out.systemPrompt.indexOf("Full body line.")).toBeLessThan(out.systemPrompt.indexOf("Procedure line."))
    expect(out.systemPrompt).not.toContain("description: d")
    expect(out.systemPrompt).not.toContain("description: p")
    expect(out.systemPrompt).toContain("active context: demo")
    expect(notes).toHaveLength(0)
  })

  test("injects cue alone and warns once when cue-platform is missing", async () => {
    const { run, notes } = setup()
    const event = { systemPrompt: "BASE", systemPromptOptions: { skills: [skillFile(SKILL)] } }
    const out = await run(event)
    await run(event)
    expect(out.systemPrompt).toContain("Full body line.")
    expect(out.systemPrompt).not.toContain("<cue-platform-skill")
    expect(notes).toEqual(["cue-platform skill not loaded by pi; not injected"])
  })

  test("injects nothing when only cue-platform is loaded", async () => {
    const { run } = setup()
    const out = await run({
      systemPrompt: "BASE",
      systemPromptOptions: { skills: [skillFile(PLATFORM, "cue-platform")] },
    })
    expect(out).toBeUndefined()
  })

  test("injects only the active task when one is set", async () => {
    const { run } = setup(0, [
      { type: "custom", customType: CUE_CONTEXT_TYPE, data: { address: "o/r/c" } },
      { type: "custom", customType: SESSION_TASK_TYPE, data: { address: "o/r/c/task/t.md" } },
    ])
    const out = await run({
      systemPrompt: "BASE",
      systemPromptOptions: { skills: both() },
    })
    expect(out.systemPrompt).toContain(
      "<cue-session-state>\nactive task: o/r/c/task/t.md\n</cue-session-state>",
    )
    expect(out.systemPrompt).not.toContain("active context: demo")
  })

  test("still injects the skill when cue status fails", async () => {
    const { run } = setup(1)
    const out = await run({
      systemPrompt: "BASE",
      systemPromptOptions: { skills: [skillFile(SKILL)] },
    })
    expect(out.systemPrompt).toContain("Full body line.")
    expect(out.systemPrompt).toContain("no active context")
  })

  test("warns once per skill and leaves the prompt alone when none is loaded", async () => {
    const { run, notes } = setup()
    const event = { systemPrompt: "BASE", systemPromptOptions: { skills: [] } }
    expect(await run(event)).toBeUndefined()
    expect(await run(event)).toBeUndefined()
    expect(notes).toEqual([
      "cue skill not loaded by pi; not injected",
      "cue-platform skill not loaded by pi; not injected",
    ])
  })

  test("warns when the skill file cannot be read", async () => {
    const { run, notes } = setup()
    const skill = { name: "cue", filePath: "/nonexistent/SKILL.md" } as Skill
    const out = await run({
      systemPrompt: "BASE",
      systemPromptOptions: { skills: [skill] },
    })
    expect(out).toBeUndefined()
    expect(notes[0]).toContain("/nonexistent/SKILL.md")
  })
})

describe("projects", () => {
  test("cue-coordinator is injected only for project contexts", () => {
    expect(injectedSkillNames(false)).toEqual(["cue", "cue-platform"])
    expect(injectedSkillNames(true)).toEqual(["cue", "cue-platform", "cue-coordinator"])
  })

  test("session state names the project", () => {
    expect(sessionState(null, "o/r/c/task/t.md", "build", "o/r/c")).toBe(
      "active task: o/r/c/task/t.md\ntask kind: build\nproject: o/r/c",
    )
    expect(sessionState("active context: c", undefined, undefined, "o/r/c")).toBe(
      "active context: c\nactive task: none\nproject: o/r/c",
    )
  })
})
