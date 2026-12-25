import { describe, expect, test } from "bun:test"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { browserProject, contextTreeArgs, newSession, tmuxWindowArgs } from "./cue-browser"

describe("newSession here", () => {
  const run = (note?: string, task?: string) => {
    const sent: string[] = []
    const pi = { sendUserMessage: (m: string) => sent.push(m) } as unknown as ExtensionAPI
    const ctx = { cwd: "/w", isIdle: () => true } as unknown as ExtensionContext
    expect(newSession(pi, ctx, "a/b/c", "here", note, task)).toBeUndefined()
    return sent
  }

  test("no task: the context alone, note kept", () => {
    expect(run()).toEqual(["/resume-open new a/b/c"])
    expect(run("see run")).toEqual(["/resume-open new a/b/c see run"])
  })
})

describe("tmuxWindowArgs", () => {
  test("runs the command under direnv exec in the window cwd", () => {
    expect(tmuxWindowArgs("ctx", "/home/pl/code/x", "pi '/cue:context:inject a/b/c'")).toEqual([
      "new-window",
      "-n",
      "ctx",
      "-c",
      "/home/pl/code/x",
      "direnv exec '/home/pl/code/x' pi '/cue:context:inject a/b/c'",
    ])
  })

  test("targets a named session exactly and switches to it", () => {
    const args = tmuxWindowArgs("ctx", "/r", "pi", "palekiwi/palekiwi")
    expect(args.slice(0, 3)).toEqual(["new-window", "-t", "=palekiwi/palekiwi:"])
    expect(args.slice(-4)).toEqual([";", "switch-client", "-t", "=palekiwi/palekiwi"])
  })

  test("quotes a cwd containing a single quote", () => {
    expect(tmuxWindowArgs("w", "/tmp/it's", "pi").at(-1)).toBe("direnv exec '/tmp/it'\\''s' pi")
  })
})

describe("contextTreeArgs", () => {
  const base = ["context", "tree", "--sort", "recency", "--json"]
  test("root scope narrows to the root's subtree across the store", () => {
    expect(contextTreeArgs(false, "root", undefined, "o/r/top")).toEqual([...base, "--root", "o/r/top", "--scope", "store"])
  })
  test("root scope without a root falls back to the store", () => {
    expect(contextTreeArgs(true, "root", undefined, undefined)).toEqual([...base, "--archived", "--no-root", "--scope", "store"])
  })
  test("project scope narrows to the project's subtree", () => {
    expect(contextTreeArgs(false, "project", "o/r/proj", "o/r/top"))
      .toEqual([...base, "--root", "o/r/proj", "--scope", "store"])
  })
  test("store scope ignores CUE_ROOT and the project", () => {
    expect(contextTreeArgs(false, "store", "o/r/proj", "o/r/top")).toEqual([...base, "--no-root", "--scope", "store"])
  })
})

describe("browserProject", () => {
  const isProject = (a: string) => a === "o/r/proj"
  test("prefers the tmux session when it names a project", () => {
    expect(browserProject("o/r/proj", "o/r/other", isProject)).toBe("o/r/proj")
  })
  test("falls back to the recorded project", () => {
    expect(browserProject("main", "o/r/other", isProject)).toBe("o/r/other")
    expect(browserProject(undefined, undefined, isProject)).toBeUndefined()
  })
})
