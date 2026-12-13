import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import {
  defaultPrompt,
  handoffName,
  handover,
  type HandoverCtx,
  type HandoverDeps,
  LIVENESS_MS,
  successorCommand,
  tmuxArgs,
} from "./cue-handover"

let store: string
let calls: { cmd: string; args: string[] }[]
let confirmed: { title: string; message: string }[]
let answer: boolean
let statusFile: string
let exitEarly: string | undefined
let slept: number[]
let pi: ExtensionAPI
let ctx: HandoverCtx
let deps: HandoverDeps
let emitted: [string, unknown][]
let gitOk: boolean

const task = "o/r/c/task/ship-it.md"

beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), "cue-handover-"))
  await mkdir(join(store, "o/r/c/task"), { recursive: true })
  await writeFile(join(store, task), "---\nstatus: open\n---\n")
  calls = []
  confirmed = []
  answer = true
  exitEarly = undefined
  slept = []
  emitted = []
  gitOk = true
  statusFile = join(store, "status")
  pi = {
    exec: async (cmd: string, args: string[]) => {
      calls.push({ cmd, args })
      if (cmd === "tmux") return { stdout: "%42\n", stderr: "", code: 0, killed: false }
      if (cmd === "git") {
        if (!gitOk) return { stdout: "", stderr: "fatal: not a git repository", code: 128, killed: false }
        if (args.includes("get-url")) return { stdout: "https://github.com/o2/r2.git\n", stderr: "", code: 0, killed: false }
        return { stdout: "abc1234\n", stderr: "", code: 0, killed: false }
      }
      return { stdout: "Created", stderr: "", code: 0, killed: false }
    },
    events: { emit: (name: string, data: unknown) => { emitted.push([name, data]) } },
  } as unknown as ExtensionAPI
  ctx = {
    cwd: store,
    hasUI: true,
    ui: {
      confirm: async (title: string, message: string) => {
        confirmed.push({ title, message })
        return answer
      },
      notify: () => {},
    },
    sessionManager: { getSessionId: () => "s-old" },
  }
  deps = {
    env: { TMUX: "/tmp/tmux-1/default,1,0" },
    root: () => store,
    now: () => new Date("2026-05-31T09:07:45Z"),
    newId: () => "s-new",
    sleep: async (ms) => {
      slept.push(ms)
      if (exitEarly !== undefined) await writeFile(statusFile, `${exitEarly}\n`)
    },
    statusFile: () => statusFile,
  }
})

afterEach(async () => {
  await rm(store, { recursive: true, force: true })
})

const run = (over: Partial<Parameters<typeof handover>[2]> = {}) =>
  handover(pi, ctx, { task, handoff: "# State\n\nNext: x", description: "ship it", ...over }, "call-1", deps)

describe("handoffName", () => {
  test("task slug and a UTC minute stamp", () => {
    expect(handoffName(task, new Date("2026-05-31T09:07:45Z"))).toBe("handoff-ship-it-20260531-0907.md")
  })
})

describe("successorCommand", () => {
  test("pi under direnv with session id, describe, inject and prompt; status captured", () => {
    const cmd = successorCommand({
      dir: "/w/it's",
      sessionId: "s-new",
      description: "ship it",
      context: "o/r/c",
      task,
      handoff: "o/r/c/trace/handoff-ship-it-20260531-0907.md",
      prompt: "go",
      statusFile: "/tmp/st",
    })
    expect(cmd).toStartWith(
      "direnv exec '/w/it'\\''s' pi --session-id 's-new' '/describe ship it' " +
        "'/cue:context:inject o/r/c --task o/r/c/task/ship-it.md " +
        "--handoff o/r/c/trace/handoff-ship-it-20260531-0907.md' 'go'; s=$?; echo $s > '/tmp/st';",
    )
    expect(cmd).toContain("read -r _")
  })

  test("tmux window opens in the background and prints its pane", () => {
    const args = tmuxArgs({
      dir: "/w", sessionId: "s", description: "d", context: "o/r/c", task,
      handoff: "h", prompt: "p", statusFile: "/tmp/st",
    })
    expect(args.slice(0, 7)).toEqual(["new-window", "-d", "-P", "-F", "#{pane_id}", "-c", "/w"])
  })
})

describe("handover", () => {
  test("a relative dir resolves against the session workdir", async () => {
    await mkdir(join(store, "sub"))
    await run({ dir: "sub" })
    expect(confirmed[0]!.message).toContain(`dir: ${join(store, "sub")}`)
  })

  test("confirms, writes the trace, opens the window, waits, reports the successor", async () => {
    const r = await run({ dir: store })
    expect(confirmed).toHaveLength(1)
    expect(confirmed[0]!.message).toContain(`task: ${task}`)
    expect(confirmed[0]!.message).toContain("description: ship it")
    expect(confirmed[0]!.message).toContain(`dir: ${store}`)
    const add = calls.find((c) => c.cmd === "env")!
    expect(add.args).toContain("cue")
    expect(add.args.slice(add.args.indexOf("add"))).toEqual([
      "add", "--dir", store, "--context", "o/r/c",
      "--harness", "pi", "--session-id", "s-old",
      "--frontmatter", `refs=${task}`,
      "--frontmatter", "repo_id=o2/r2", "--frontmatter", "commit_hash=abc1234",
      "--type", "trace", "--file", expect.any(String), "handoff-ship-it-20260531-0907.md",
    ])
    const git = calls.filter((c) => c.cmd === "git")
    expect(git.map((c) => c.args)).toEqual([
      ["remote", "get-url", "origin"],
      ["rev-parse", "--short", "HEAD"],
    ])
    const tmux = calls.find((c) => c.cmd === "tmux")!
    expect(tmux.args.at(-1)).toContain(`'${defaultPrompt(task).replace(/'/g, "'\\''")}'`)
    expect(tmux.args.at(-1)).toContain("--handoff o/r/c/trace/handoff-ship-it-20260531-0907.md")
    expect(calls.findIndex((c) => c.cmd === "env")).toBeLessThan(calls.findIndex((c) => c.cmd === "tmux"))
    expect(slept).toEqual([LIVENESS_MS])
    expect(r.details).toEqual({
      task,
      handoff: "o/r/c/trace/handoff-ship-it-20260531-0907.md",
      sessionId: "s-new",
      pane: "%42",
    })
  })

  test("records a session_handover activity naming both sessions after the successor survives", async () => {
    await run({ dir: store })
    const add = calls.find((c) => c.cmd === "cue" && c.args[0] === "activity")!
    expect(add.args.slice(0, 6)).toEqual(["activity", "add", "--context", "o/r/c", "--kind", "session_handover"])
    expect(JSON.parse(add.args[add.args.indexOf("--details") + 1]!)).toEqual({
      task,
      handoff: "o/r/c/trace/handoff-ship-it-20260531-0907.md",
      from: "s-old",
      to: "s-new",
      pane: "%42",
      dir: store,
    })
    expect(add.args.slice(-4)).toEqual(["--harness", "pi", "--session-id", "s-old"])
    expect(calls.findIndex((c) => c.cmd === "tmux")).toBeLessThan(calls.indexOf(add))
  })

  test("emits cue:session-handover for the NATS publisher", async () => {
    await run()
    expect(emitted).toEqual([
      [
        "cue:session-handover",
        {
          task,
          handoff: "o/r/c/trace/handoff-ship-it-20260531-0907.md",
          from: "s-old",
          to: "s-new",
          actor: "agent",
        },
      ],
    ])
  })

  test("a dir outside git names no revision and leaves the trace to cue", async () => {
    gitOk = false
    await run()
    const add = calls.find((c) => c.cmd === "env")!
    expect(add.args.join(" ")).not.toContain("repo_id=")
    expect(add.args.join(" ")).not.toContain("commit_hash=")
  })

  test("a given prompt replaces the default", async () => {
    await run({ prompt: "proceed immediately" })
    const tmux = calls.find((c) => c.cmd === "tmux")!
    expect(tmux.args.at(-1)).toContain("'proceed immediately'")
    expect(tmux.args.at(-1)).not.toContain("Wait for my confirmation")
  })

  test("declining writes nothing and opens nothing", async () => {
    answer = false
    const r = await run()
    expect(r.details.declined).toBe(true)
    expect(calls).toEqual([])
  })

  test("pi exiting within the liveness window is an error", async () => {
    exitEarly = "1"
    await expect(run()).rejects.toThrow("pi exited early with status 1 (window %42 kept open)")
    expect(existsSync(statusFile)).toBe(false)
    expect(calls.some((c) => c.cmd === "cue" && c.args[0] === "activity")).toBe(false)
    expect(emitted).toEqual([])
  })

  const none = () => {}
  test.each<[string, () => void, string, Partial<Parameters<typeof handover>[2]>]>([
    ["outside tmux", () => { deps.env = {} }, "not inside tmux", {}],
    ["without UI", () => { ctx.hasUI = false }, "no UI", {}],
    ["on a non-task address", none, "not a task address", { task: "o/r/c" }],
    ["on a missing task", none, "no such task", { task: "o/r/c/task/nope.md" }],
    ["on an empty description", none, "description is empty", { description: "  " }],
    ["on a missing dir", none, "no such directory", { dir: "/nonexistent/x" }],
  ])("fails %s before confirming", async (_n, arrange, message, over) => {
    arrange()
    await expect(run(over)).rejects.toThrow(message)
    expect(confirmed).toEqual([])
    expect(calls).toEqual([])
  })
})
