import { describe, expect, test } from "bun:test"
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent"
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
  test("appends only the session state outside a project", async () => {
    const { run, notes } = setup()
    const out = await run({ systemPrompt: "BASE", systemPromptOptions: { skills: [] } })
    expect(out.systemPrompt.startsWith("BASE\n\n<cue-session-state>\nactive context: demo")).toBe(true)
    expect(out.systemPrompt.endsWith("active task: none\n</cue-session-state>")).toBe(true)
    expect(out.systemPrompt).not.toContain("-skill")
    expect(notes).toHaveLength(0)
  })

  test("injects only the active task when one is set", async () => {
    const { run } = setup(0, [
      { type: "custom", customType: CUE_CONTEXT_TYPE, data: { address: "o/r/c" } },
      { type: "custom", customType: SESSION_TASK_TYPE, data: { address: "o/r/c/task/t.md" } },
    ])
    const out = await run({ systemPrompt: "BASE", systemPromptOptions: { skills: [] } })
    expect(out.systemPrompt).toContain(
      "<cue-session-state>\nactive task: o/r/c/task/t.md\n</cue-session-state>",
    )
    expect(out.systemPrompt).not.toContain("active context: demo")
  })

  test("explains an unresolved context when cue status fails", async () => {
    const { run } = setup(1)
    const out = await run({ systemPrompt: "BASE", systemPromptOptions: { skills: [] } })
    expect(out.systemPrompt).toContain("no active context")
  })
})

describe("projects", () => {
  test("cue-coordinator is injected only for project contexts", () => {
    expect(injectedSkillNames(false)).toEqual([])
    expect(injectedSkillNames(true)).toEqual(["cue-coordinator"])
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
