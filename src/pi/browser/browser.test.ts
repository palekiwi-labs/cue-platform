import { describe, expect, test } from "bun:test"
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent"
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui"
import { CueBrowser, type BrowserDeps, type BrowserStart } from "./browser"
import { parseContextTree } from "./model"
import type { StoreArtifact } from "../task-graph/graph"
import type { TaskCounts } from "../lib/task-counts"

async function setup(view: BrowserStart["view"] = "contexts", days = 30, taskCounts = new Map<string, TaskCounts>()) {
  const saved: number[] = []
  const resumed: string[] = []
  const artifactsOf: string[] = []
  const setTasks: string[] = []
  const newSessions: { address: string; task?: string }[] = []
  const artifacts: StoreArtifact[] = []
  const contexts = parseContextTree(JSON.stringify({ roots: [
    { context: "fresh", scope: "o/r", last_logged_at: Math.floor(Date.now() / 1000), children: [] },
    { context: "old-context", scope: "o/r", children: [] },
  ] }))
  const deps = {
    recencyDays: () => days,
    saveRecencyDays: (d: number) => saved.push(d),
    loadContexts: async () => contexts,
    loadTaskCounts: async () => taskCounts,
    sessionAddress: () => undefined,
    loadActivity: async () => [{
      id: "old", timestamp: 0, kind: "artifact_created", host: null, harness: null,
      sessionId: null, details: { address: "old-activity" },
    }],
    loadLog: async () => [{ title: "old-log", timestamp: 0 }],
    loadSessions: async () => [{ path: "/missing", cwd: "/w", address: "o/r/old-context", description: "old-session", modified: 0, tokens: null }],
    currentSession: () => undefined,
    currentCwd: () => ({ cwd: "/w" }),
    resume: (s: { path: string }) => { resumed.push(s.path); return undefined },
    storeRoot: () => "/cue",
    loadArtifacts: async (address: string) => { artifactsOf.push(address); return artifacts },
    setTask: async (address: string) => { setTasks.push(address); return undefined },
    newSession: (address: string, _t: unknown, task?: string) => {
      newSessions.push({ address, task })
      return undefined
    },
  } as unknown as BrowserDeps
  const tui = { requestRender() {}, terminal: { rows: 30, columns: 160 } } as unknown as TUI
  const theme = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as unknown as Theme
  const kb = new TuiKeybindingsManager(TUI_KEYBINDINGS) as KeybindingsManager
  const start = view === "contexts" || view === "sessions"
    ? { view }
    : { view, context: { address: "o/r/fresh", slug: "fresh" } }
  const browser = new CueBrowser(tui, theme, kb, deps, () => {}, start, "here")
  await new Promise(resolve => setTimeout(resolve, 0))
  return { browser, saved, resumed, artifactsOf, setTasks, newSessions, artifacts, text: () => browser.render(160).join("\n") }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe("CueBrowser alt+a artifacts", () => {
  test("sessions: opens the highlighted session's context, esc returns", async () => {
    const s = await setup("sessions", 0)
    s.browser.handleInput("\x1ba")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/old-context"])
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("old-context")
  })

  test("activity: artifacts replace activity, esc goes past both", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("\x01")
    await tick()
    s.browser.handleInput("\x1ba")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/fresh"])
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("old-context")
  })

  test("contexts: alt+a opens artifacts, enter resumes the newest session", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("\x1ba")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/fresh"])
    s.browser.handleInput("\x1b")
    s.browser.handleInput("\r")
    await tick()
    expect(s.resumed).toEqual([])
    expect(s.text()).toContain("no sessions in fresh; ctrl+s for a new one")
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("\r")
    await tick()
    expect(s.resumed).toEqual(["/missing"])
  })
  test("artifacts: a sets the selected task as the active task", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { status: "open" } },
    )
    s.browser.handleInput("r")
    await tick()
    s.browser.handleInput("a")
    await tick()
    expect(s.setTasks).toEqual([])
    s.browser.handleInput("j")
    s.browser.handleInput("a")
    await tick()
    expect(s.setTasks).toEqual(["o/r/fresh/task/t.md"])
  })
  test("artifacts: task tree with plan under its task, s starts a session on it", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { status: "open", kind: "build" } },
      { address: "o/r/fresh/plan/p.md", type: "plan", name: "p", frontmatter: { parent: "o/r/fresh/task/t.md" } },
    )
    s.browser.handleInput("r")
    await tick()
    const lines = s.text().split("\n")
    const task = lines.findIndex((l) => l.trimEnd().endsWith("build"))
    expect(task).toBeGreaterThan(0)
    expect(lines[task + 1]).toMatch(/plan +p/)
    s.browser.handleInput("j")
    s.browser.handleInput("s")
    await tick()
    expect(s.newSessions).toEqual([{ address: "o/r/fresh", task: "o/r/fresh/task/t.md" }])
  })
})

describe("CueBrowser recency", () => {
  for (const view of ["contexts", "activity", "log", "sessions"] as const) {
    test(`${view}: all-time follows 30d and wraps both ways`, async () => {
      const s = await setup(view)
      expect(s.text()).toContain("recent 30d")
      s.browser.handleInput("\x1b[1;5A")
      expect(s.text()).toContain("all-time")
      expect(s.text()).not.toContain("0d")
      expect(s.text()).not.toContain("recent/all")
      s.browser.handleInput("\x1b[1;5A")
      expect(s.text()).toContain("recent 1d")
      s.browser.handleInput("\x1b[1;5B")
      expect(s.text()).toContain("all-time")
      s.browser.handleInput("\x1b[1;5B")
      expect(s.text()).toContain("recent 30d")
      expect(s.saved).toEqual([0, 1, 0, 30])
    })
  }

  for (const [view, old] of [["contexts", "old-context"], ["activity", "old-activity"], ["log", "old-log"], ["sessions", "old-context"]] as const) {
    test(`${view}: stored all-time shows old rows, narrowing hides them`, async () => {
      const s = await setup(view, 0)
      expect(s.text()).toContain("all-time")
      expect(s.text()).toContain(old)
      s.browser.handleInput("\x1b[1;5A")
      expect(s.text()).not.toContain(old)
    })
  }

  test("tab no longer changes the context window", async () => {
    const s = await setup()
    s.browser.handleInput("\t")
    expect(s.text()).toContain("recent 30d")
    expect(s.text()).not.toContain("old-context")
    expect(s.saved).toEqual([])
  })

  test("sessions tab still selects labeled, without a separate all subset", async () => {
    const s = await setup("sessions", 0)
    s.browser.handleInput("\t")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(s.text()).toContain("(labeled)")
    s.browser.handleInput("\t")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(s.text()).toContain("(all-time)")
  })
})

describe("CueBrowser task counts", () => {
  test("context rows show outstanding wip and open counts with an urgency mark", async () => {
    const s = await setup("contexts", 0, new Map([["o/r/fresh", { open: 3, wip: 1, urgent: 1 }]]))
    await tick()
    const line = (slug: string) => s.text().split("\n").find((l) => l.includes(slug)) ?? ""
    expect(line("fresh")).toMatch(/! 1w 3o/)
    expect(line("old-context")).not.toMatch(/\d[wo]/)
  })
})
