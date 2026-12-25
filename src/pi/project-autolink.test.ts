import { describe, expect, test } from "bun:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { CUE_CONTEXT_TYPE } from "./lib/current-context"
import { registerProjectAutolink } from "./project-autolink"

const PROJECT = "a/b/projects"

function setup(opts: { flag?: string; tmux?: string; projects?: string[] } = {}) {
  const linked: string[] = []
  let start: ((e: unknown, ctx: unknown) => Promise<void>) | undefined
  const pi = {
    getFlag: () => opts.flag,
    on: (ev: string, h: (e: unknown, ctx: unknown) => Promise<void>) => {
      if (ev === "session_start") start = h
    },
  } as unknown as ExtensionAPI
  registerProjectAutolink(pi, {
    tmuxSession: () => ("tmux" in opts ? opts.tmux : PROJECT),
    isProject: (a) => (opts.projects ?? [PROJECT]).includes(a),
    link: async (_pi, _ctx, address) => {
      linked.push(address)
    },
  })
  const run = (reason: string, branch: unknown[] = []) =>
    start!({ reason }, { cwd: "/w", sessionManager: { getBranch: () => branch } })
  return { linked, run }
}

describe("registerProjectAutolink", () => {
  test("links a fresh session to the tmux session's project", async () => {
    const s = setup()
    await s.run("startup")
    await s.run("new")
    expect(s.linked).toEqual([PROJECT, PROJECT])
  })

  test("leaves resumed and forked sessions alone", async () => {
    const s = setup()
    await s.run("resume")
    await s.run("fork")
    await s.run("reload")
    expect(s.linked).toEqual([])
  })

  test("leaves a session that already has messages alone", async () => {
    const s = setup()
    await s.run("startup", [{ type: "message" }])
    expect(s.linked).toEqual([])
  })

  test("leaves an already linked session alone", async () => {
    const s = setup()
    await s.run("startup", [{ type: "custom", customType: CUE_CONTEXT_TYPE, data: { address: "a/b/x" } }])
    expect(s.linked).toEqual([])
  })

  test("yields to --cue-inject", async () => {
    const s = setup({ flag: "a/b/x" })
    await s.run("startup")
    expect(s.linked).toEqual([])
  })

  test("needs a tmux session named after a project context", async () => {
    const outside = setup({ tmux: undefined })
    await outside.run("startup")
    const other = setup({ tmux: "a/b/not-a-project" })
    await other.run("startup")
    expect([...outside.linked, ...other.linked]).toEqual([])
  })
})
