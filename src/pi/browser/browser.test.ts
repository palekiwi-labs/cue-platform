import { describe, expect, test } from "bun:test"
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent"
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS, type TUI } from "@earendil-works/pi-tui"
import { CueBrowser, type BrowserDeps, type BrowserStart } from "./browser"
import { parseContextTree } from "./model"
import type { StoreArtifact } from "../task-graph/graph"
import type { TaskCounts } from "../lib/task-counts"

async function setup(view: BrowserStart["view"] = "contexts", days = 30, taskCounts = new Map<string, TaskCounts>()) {
  const saved: number[] = []
  const resumed: { path: string; target: string }[] = []
  const artifactsOf: string[] = []
  const setTasks: string[] = []
  const setPriorities: [string, string][] = []
  const newSessions: { address: string; target?: string; task?: string }[] = []
  const artifacts: StoreArtifact[] = []
  const contexts = parseContextTree(JSON.stringify({ roots: [
    { context: "fresh", scope: "o/r", last_logged_at: Math.floor(Date.now() / 1000), children: [] },
    { context: "old-context", scope: "o/r", children: [] },
  ] }))
  const deps = {
    recencyDays: () => days,
    saveRecencyDays: (d: number) => saved.push(d),
    loadContexts: async () => contexts,
    root: () => undefined,
    project: () => "o/r/proj",
    loadTaskCounts: async () => taskCounts,
    sessionAddress: () => undefined,
    loadLog: async () => [{ title: "old-log", timestamp: 0 }],
    loadSessions: async () => [{ path: "/missing", cwd: "/w", address: "o/r/old-context", description: "old-session", modified: 0, tokens: null }],
    currentSession: () => undefined,
    currentCwd: () => ({ cwd: "/w" }),
    resume: (s: { path: string }, target: string) => { resumed.push({ path: s.path, target }); return undefined },
    storeRoot: () => "/cue",
    loadArtifacts: async (address: string) => { artifactsOf.push(address); return artifacts },
    setTask: async (address: string) => { setTasks.push(address); return undefined },
    setPriority: async (address: string, priority: string) => {
      setPriorities.push([address, priority])
      const a = artifacts.find((x) => x.address === address)
      if (a) a.frontmatter.metadata = { ...(a.frontmatter.metadata as object), priority }
      return { changes: [] }
    },
    newSession: (address: string, target: string, task?: string) => {
      newSessions.push({ address, target, task })
      return undefined
    },
  } as unknown as BrowserDeps
  const written: string[] = []
  let hardware = false
  let overlay: { render(w: number): string[]; handleInput?(d: string): void } | undefined
  const tui = {
    requestRender() {},
    showOverlay: (c: typeof overlay) => {
      overlay = c
      return { hide: () => { if (overlay === c) overlay = undefined } }
    },
    terminal: { rows: 30, columns: 160, write: (d: string) => written.push(d) },
    getShowHardwareCursor: () => hardware,
    setShowHardwareCursor: (on: boolean) => { hardware = on },
  } as unknown as TUI
  const theme = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as unknown as Theme
  const kb = new TuiKeybindingsManager(TUI_KEYBINDINGS) as KeybindingsManager
  const start = view === "contexts" || view === "sessions"
    ? { view }
    : { view, context: { address: "o/r/fresh", slug: "fresh" } }
  const inner = new CueBrowser(tui, theme, kb, deps, () => {}, start)
  const browser = new Proxy(inner, {
    get(target, prop, recv) {
      if (prop === "handleInput") return (d: string) => overlay?.handleInput ? overlay.handleInput(d) : target.handleInput(d)
      const val = Reflect.get(target, prop, recv)
      return typeof val === "function" ? val.bind(target) : val
    },
    set(target, prop, val) { return Reflect.set(target, prop, val) },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  return { browser, overlay: () => overlay?.render(80).join("\n") ?? "", written, hardware: () => hardware, saved, resumed, artifactsOf, setTasks, setPriorities, newSessions, artifacts, text: () => browser.render(160).join("\n") }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe("CueBrowser navigation keys", () => {
  test("sessions: a opens the highlighted session's context, esc returns", async () => {
    const s = await setup("sessions", 0)
    s.browser.handleInput("a")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/old-context"])
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("old-context")
  })

  test("log: artifacts replace log, esc goes past both", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("b")
    await tick()
    s.browser.handleInput("a")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/fresh"])
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("old-context")
  })

  test("log: n opens a session in tmux, N here; no target tag", async () => {
    const s = await setup("log", 0)
    expect(s.text()).not.toContain("[tmux]")
    expect(s.text()).not.toContain("[here]")
    s.browser.handleInput("n")
    s.browser.handleInput("N")
    await tick()
    expect(s.newSessions.map((x) => x.target)).toEqual(["tmux", "here"])
  })

  test("log: chords are gone, v menu has preview keys", async () => {
    const s = await setup("log", 0)
    s.browser.handleInput("\x13")
    expect(s.newSessions).toEqual([])
    s.browser.handleInput("v")
    expect(s.overlay()).toContain("view: log")
    expect(s.overlay()).toContain("preview on/off")
    expect(s.overlay()).toContain("reload")
  })

  test("contexts: a opens artifacts, r resumes the newest session", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("a")
    await tick()
    expect(s.artifactsOf).toEqual(["o/r/fresh"])
    s.browser.handleInput("\x1b")
    s.browser.handleInput("r")
    await tick()
    expect(s.resumed).toEqual([])
    expect(s.text()).toContain("no sessions in fresh; n for a new one")
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("r")
    await tick()
    expect(s.resumed).toEqual([{ path: "/missing", target: "tmux" }])
  })

  test("contexts: R resumes here, enter does nothing", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("\r")
    await tick()
    expect(s.resumed).toEqual([])
    s.browser.handleInput("R")
    await tick()
    expect(s.resumed).toEqual([{ path: "/missing", target: "here" }])
  })

  test("contexts: n opens a session in tmux, N here", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("n")
    s.browser.handleInput("N")
    expect(s.newSessions).toEqual([
      { address: "o/r/fresh", target: "tmux", task: undefined },
      { address: "o/r/fresh", target: "here", task: undefined },
    ])
  })

  test("artifacts: l sets the selected task as the active task", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { metadata: { status: "open" } } },
    )
    s.browser.handleInput("v")
    s.browser.handleInput("r")
    await tick()
    s.browser.handleInput("l")
    await tick()
    expect(s.setTasks).toEqual([])
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("l")
    await tick()
    expect(s.setTasks).toEqual(["o/r/fresh/task/t.md"])
  })

  test("artifacts: P picks a priority for the selected task and redrawing shows it", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { metadata: { status: "open", priority: "normal", kind: "build" } } },
    )
    s.browser.handleInput("v")
    s.browser.handleInput("r")
    await tick()
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("P")
    expect(s.overlay()).toContain("j/k priority")
    expect(s.overlay()).toContain("normal ✓")
    s.browser.handleInput("\x1b[A")
    s.browser.handleInput("\r")
    await tick()
    expect(s.setPriorities).toEqual([["o/r/fresh/task/t.md", "high"]])
    expect(s.overlay()).toBe("")
    expect(s.text()).toContain("› t")
  })

  test("artifacts: P is refused on a non-task row and escape cancels", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/spec/index.md", type: "spec", name: "index", frontmatter: {} },
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { metadata: { status: "open", priority: "low", kind: "build" } } },
    )
    s.browser.handleInput("v")
    s.browser.handleInput("r")
    await tick()
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("P")
    expect(s.text()).toContain("priority is set on tasks only")
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("P")
    expect(s.overlay()).toContain("low ✓")
    s.browser.handleInput("\x1b")
    expect(s.setPriorities).toEqual([])
    expect(s.overlay()).toBe("")
  })

  test("artifacts: task tree with plan under its task, n starts a session on it", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push(
      { address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { metadata: { status: "open", kind: "build" } } },
      { address: "o/r/fresh/plan/p.md", type: "plan", name: "p", frontmatter: { parent: "o/r/fresh/task/t.md" } },
    )
    s.browser.handleInput("v")
    s.browser.handleInput("r")
    await tick()
    const lines = s.text().split("\n")
    const task = lines.findIndex((l) => l.trimEnd().endsWith("build"))
    expect(task).toBeGreaterThan(0)
    expect(lines[task + 1]).toMatch(/plan +p/)
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("n")
    await tick()
    expect(s.newSessions).toEqual([{ address: "o/r/fresh", target: "tmux", task: "o/r/fresh/task/t.md" }])
  })

  test("artifacts: j and k are not bound", async () => {
    const s = await setup("artifacts", 30)
    s.artifacts.push({ address: "o/r/fresh/task/t.md", type: "task", name: "t", frontmatter: { metadata: { status: "open" } } })
    s.browser.handleInput("v")
    s.browser.handleInput("r")
    await tick()
    s.browser.handleInput("j")
    s.browser.handleInput("l")
    await tick()
    expect(s.setTasks).toEqual([])
  })
})

describe("CueBrowser normal and insert mode", () => {
  test("old chords are gone from the contexts view", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("\x13")
    s.browser.handleInput("\x1ba")
    await tick()
    expect(s.newSessions).toEqual([])
    expect(s.artifactsOf).toEqual([])
  })

  test("letters type into the filter in insert mode instead of running", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("i")
    for (const c of "nrab") s.browser.handleInput(c)
    await tick()
    expect(s.newSessions).toEqual([])
    expect(s.resumed).toEqual([])
    expect(s.artifactsOf).toEqual([])
    expect(s.text()).toContain("nrab")
  })

  test("sessions: D asks before deleting in normal mode, types in insert mode", async () => {
    const s = await setup("sessions", 0)
    s.browser.handleInput("i")
    s.browser.handleInput("D")
    expect(s.text()).not.toMatch(/delete .*\?/i)
    s.browser.handleInput("\x7f")
    s.browser.handleInput("\x1b")
    s.browser.handleInput("D")
    expect(s.text()).toMatch(/delete/i)
  })

  test("v opens the view menu; t there switches contexts to flat", async () => {
    const s = await setup("contexts", 0)
    expect(s.text()).toContain("tree")
    s.browser.handleInput("v")
    expect(s.overlay()).toContain("view: contexts")
    s.browser.handleInput("t")
    expect(s.overlay()).toBe("")
    expect(s.text()).toMatch(/Cue contexts.*flat/)
  })

  test("the hint line only points at help; help lists the v menu keys", async () => {
    const s = await setup("contexts", 0)
    expect(s.text()).toContain("? keys")
    expect(s.text()).not.toContain("link session")
    s.browser.handleInput("?")
    expect(s.overlay()).toContain("v t")
    expect(s.overlay()).toMatch(/R +resume here/)
  })

  test("ctrl+up widens recency in insert mode too", async () => {
    const s = await setup("contexts")
    s.browser.handleInput("i")
    s.browser.handleInput("\x1b[1;5A")
    expect(s.text()).toContain("all-time")
  })

  for (const view of ["contexts", "sessions"] as const) {
    test(`${view}: s cycles the scope in normal mode, types in insert mode`, async () => {
      const s = await setup(view, 0)
      expect(s.text()).toMatch(/^.* project /)
      s.browser.handleInput("i")
      s.browser.handleInput("s")
      expect(s.text()).toMatch(/^.* project /)
      s.browser.handleInput("\x7f")
      s.browser.handleInput("\x1b")
      s.browser.handleInput("s")
      await tick()
      expect(s.text()).not.toMatch(/^.* project /)
      s.browser.handleInput("s")
      await tick()
      expect(s.text()).toMatch(/^.* project /)
    })
  }
})

describe("CueBrowser contexts modal filter", () => {
  test("opens in normal mode: letters do not filter, arrows move", async () => {
    const s = await setup("contexts", 0)
    expect(s.text()).toContain("NORMAL")
    s.browser.handleInput("o")
    expect(s.text()).toContain("fresh")
    s.browser.handleInput("\x1b[B")
    s.browser.handleInput("r")
    await tick()
    expect(s.resumed).toEqual([{ path: "/missing", target: "tmux" }])
  })

  test("slash enters insert mode and typing filters; escape keeps the filter", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("/")
    expect(s.text()).toContain("INSERT")
    for (const c of "old") s.browser.handleInput(c)
    expect(s.text()).not.toContain("fresh")
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("NORMAL")
    expect(s.text()).toContain("old-context")
    expect(s.text()).not.toContain("fresh")
  })

  test("escape in insert mode only leaves insert mode; q types a letter there", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("/")
    s.browser.handleInput("q")
    expect(s.text()).toContain("INSERT")
    s.browser.handleInput("\x1b")
    expect(s.text()).toContain("NORMAL")
  })

  test("insert mode shows a thin bar cursor, normal mode restores the default", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("/")
    expect(s.written).toEqual(["\x1b[6 q"])
    expect(s.hardware()).toBe(true)
    s.browser.handleInput("a")
    s.browser.handleInput("\x1b")
    expect(s.written).toEqual(["\x1b[6 q", "\x1b[2 q"])
    expect(s.hardware()).toBe(false)
  })

  test("closing from insert mode restores the cursor", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("i")
    expect(s.written.at(-1)).toBe("\x1b[6 q")
    s.browser.handleInput("\x1b")
    s.browser.handleInput("N")
    await tick()
    expect(s.newSessions.length).toBe(1)
    expect(s.written.at(-1)).toBe("\x1b[2 q")
    expect(s.hardware()).toBe(false)
  })

  test("create-child prompt shows the bar until escape", async () => {
    const s = await setup("contexts", 0)
    s.browser.handleInput("c")
    expect(s.written.at(-1)).toBe("\x1b[6 q")
    expect(s.hardware()).toBe(true)
    s.browser.handleInput("\x1b")
    expect(s.written.at(-1)).toBe("\x1b[2 q")
    expect(s.hardware()).toBe(false)
  })

  test("describe prompt shows the bar until escape", async () => {
    const s = await setup("sessions", 0)
    s.browser.handleInput("d")
    expect(s.written.at(-1)).toBe("\x1b[6 q")
    s.browser.handleInput("\x1b")
    expect(s.written.at(-1)).toBe("\x1b[2 q")
  })

  for (const view of ["sessions", "log"] as const) {
    test(`${view}: opens in normal mode, i filters, escape returns to normal`, async () => {
      const s = await setup(view, 0)
      expect(s.text()).toContain("NORMAL")
      s.browser.handleInput("x")
      expect(s.text()).toContain("old-")
      s.browser.handleInput("i")
      expect(s.text()).toContain("INSERT")
      for (const c of "zzz") s.browser.handleInput(c)
      expect(s.text()).not.toContain(view === "log" ? "old-log" : "old-session")
      s.browser.handleInput("\x1b")
      expect(s.text()).toContain("NORMAL")
    })
  }

  test("artifacts view has no filter and no marker", async () => {
    const s = await setup("artifacts", 30)
    expect(s.text()).not.toContain("NORMAL")
    expect(s.text()).not.toContain("INSERT")
  })

  test("q closes in normal mode", async () => {
    let closed = 0
    const s = await setup("contexts", 0)
    ;(s.browser as unknown as { done: () => void }).done = () => closed++
    s.browser.handleInput("q")
    expect(closed).toBe(1)
  })
})

describe("CueBrowser recency", () => {
  for (const view of ["contexts", "log", "sessions"] as const) {
    test(`${view}: all-time follows 30d and wraps both ways`, async () => {
      const s = await setup(view)
      const up = () => s.browser.handleInput("\x1b[1;5A")
      const down = () => s.browser.handleInput("\x1b[1;5B")
      expect(s.text()).toContain("recent 30d")
      up()
      expect(s.text()).toContain("all-time")
      expect(s.text()).not.toContain("0d")
      expect(s.text()).not.toContain("recent/all")
      up()
      expect(s.text()).toContain("recent 1d")
      down()
      expect(s.text()).toContain("all-time")
      down()
      expect(s.text()).toContain("recent 30d")
      expect(s.saved).toEqual([0, 1, 0, 30])
    })
  }

  for (const [view, old] of [["contexts", "old-context"], ["log", "old-log"], ["sessions", "old-context"]] as const) {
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
  test("context rows show a task bar; contexts without tasks show none", async () => {
    const s = await setup("contexts", 0, new Map([["o/r/fresh", { done: 2, wip: 1, open: 0, top: 1 }]]))
    await tick()
    const line = (slug: string) => s.text().split("\n").find((l) => l.includes(slug)) ?? ""
    expect(line("fresh").replace(/\x1b\[\d+m/g, "")).toContain("■■▩")
    expect(line("old-context")).not.toMatch(/[■▩□]/)
  })
})

describe("CueBrowser scope", () => {
  async function open(root: string | undefined, view: "contexts" | "sessions" = "contexts", project?: string) {
    const scopes: string[] = []
    const deps = {
      recencyDays: () => 30,
      saveRecencyDays: () => {},
      loadContexts: async (_: boolean, scope: string) => { scopes.push(scope); return [] },
      root: () => root,
      project: () => project,
      loadSessions: async () => [],
      currentSession: () => undefined,
      loadTaskCounts: async () => new Map(),
      sessionAddress: () => undefined,
    } as unknown as BrowserDeps
    const tui = {
      requestRender() {},
      terminal: { rows: 30, columns: 160, write: () => {} },
      getShowHardwareCursor: () => false,
      setShowHardwareCursor: () => {},
    } as unknown as TUI
    const theme = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as unknown as Theme
    const kb = new TuiKeybindingsManager(TUI_KEYBINDINGS) as KeybindingsManager
    const browser = new CueBrowser(tui, theme, kb, deps, () => {}, { view })
    await tick()
    return { browser, scopes, text: () => browser.render(160).join("\n") }
  }

  for (const view of ["contexts", "sessions"] as const) {
    test(`${view}: starts in the project scope; s cycles project, root and store`, async () => {
      const { browser, scopes, text } = await open("o/r/top", view, "o/r/proj")
      expect(text()).toMatch(/^.* project /)
      browser.handleInput("s"); await tick()
      expect(text()).toMatch(/^.* root /)
      for (let i = 0; i < 2; i++) { browser.handleInput("s"); await tick() }
      expect(scopes).toEqual(["project", "root", "store", "project"])
    })
  }

  test("without a project starts in the root scope", async () => {
    const { browser, scopes } = await open("o/r/top")
    for (let i = 0; i < 2; i++) { browser.handleInput("s"); await tick() }
    expect(scopes).toEqual(["root", "store", "root"])
  })

  test("without a project or root stays in the store", async () => {
    const { browser, scopes, text } = await open(undefined)
    expect(text()).toMatch(/^.* all /)
    browser.handleInput("s"); await tick()
    expect(scopes).toEqual(["store"])
  })
})
