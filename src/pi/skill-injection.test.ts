import { describe, expect, test } from "bun:test"
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent"
import {
  cueSections,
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

describe("cueSections", () => {
  test("names a section per skill, in order, then the state", () => {
    const s = cueSections(
      [
        { name: "cue", body: "# cue\nbody\n", path: "/s/cue/SKILL.md" },
        { name: "cue-coordinator", body: "# c\nsteps", path: "/s/c/SKILL.md" },
      ],
      "active: x",
    )
    expect(Object.keys(s)).toEqual(["cue-skill", "cue-coordinator-skill", "cue-session-state"])
    expect(s["cue-skill"]).toContain("(/s/cue/SKILL.md)")
    expect(s["cue-skill"].endsWith("\n\n# cue\nbody")).toBe(true)
    expect(s["cue-session-state"]).toBe("active: x")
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
    const event = { systemPrompt: "BASE", systemPromptOptions: { skills: [], sections: {} as Record<string, string> } }
    expect(await run(event)).toBeUndefined()
    expect(Object.keys(event.systemPromptOptions.sections)).toEqual(["cue-session-state"])
    expect(event.systemPromptOptions.sections["cue-session-state"]).toBe("active context: demo\n  kind: work\nactive task: none")
    expect(notes).toHaveLength(0)
  })

  test("drops a skill section left from an earlier turn", async () => {
    const { run } = setup()
    const sections: Record<string, string> = { "cue-coordinator-skill": "old", other: "kept" }
    await run({ systemPromptOptions: { skills: [], sections } })
    expect(Object.keys(sections).sort()).toEqual(["cue-session-state", "other"])
  })

  test("injects only the active task when one is set", async () => {
    const { run } = setup(0, [
      { type: "custom", customType: CUE_CONTEXT_TYPE, data: { address: "o/r/c" } },
      { type: "custom", customType: SESSION_TASK_TYPE, data: { address: "o/r/c/task/t.md" } },
    ])
    const sections: Record<string, string> = {}
    await run({ systemPromptOptions: { skills: [], sections } })
    expect(sections["cue-session-state"]).toBe("active task: o/r/c/task/t.md")
  })

  test("explains an unresolved context when cue status fails", async () => {
    const { run } = setup(1)
    const sections: Record<string, string> = {}
    await run({ systemPromptOptions: { skills: [], sections } })
    expect(sections["cue-session-state"]).toContain("no active context")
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
