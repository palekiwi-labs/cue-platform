import { expect, test } from "bun:test"
import { homedir } from "node:os"
import {
  currentWorkdir,
  publishTmuxWorkdir,
  recordedWorkdir,
  resolveFrom,
  resolveToolPath,
  SESSION_WORKDIR_TYPE,
  TMUX_WORKDIR_OPTION,
  withWorkdirSection,
  workdirState,
} from "./session-workdir"

const entry = (path: unknown) => ({ type: "custom", customType: SESSION_WORKDIR_TYPE, data: { path } })
const ctx = (branch: unknown[], anchor = "/anchor") => ({
  cwd: anchor,
  sessionManager: { getCwd: () => anchor, getBranch: () => branch as never },
})

test("newest entry on the branch wins", () => {
  expect(recordedWorkdir([entry("/a"), entry("/b")] as never)).toBe("/b")
  expect(recordedWorkdir([] as never)).toBeUndefined()
  expect(recordedWorkdir([entry("rel")] as never)).toBeUndefined()
})

test("without an entry the workdir is the anchor", () => {
  expect(currentWorkdir(ctx([]))).toBe("/anchor")
})

test("an existing recorded directory is the workdir", () => {
  expect(workdirState(ctx([entry("/tmp")]))).toEqual({
    workdir: "/tmp",
    anchor: "/anchor",
    recorded: "/tmp",
    missing: false,
  })
})

test("a missing recorded directory falls back to the anchor", () => {
  const s = workdirState(ctx([entry("/gone")]), () => false)
  expect(s.workdir).toBe("/anchor")
  expect(s.missing).toBe(true)
})

test("resolveFrom expands ~ and resolves relative paths", () => {
  expect(resolveFrom("/a/b", "../c")).toBe("/a/c")
  expect(resolveFrom("/a", "~/x")).toBe(`${homedir()}/x`)
  expect(resolveFrom("/a", "/abs")).toBe("/abs")
})

test("the cwd section is replaced only when the workdir differs", () => {
  const prompt = "pre\n<cwd>\n/anchor\n</cwd>\npost"
  expect(withWorkdirSection(prompt, "/anchor", "/anchor")).toBe(prompt)
  const out = withWorkdirSection(prompt, "/anchor", "/work")
  expect(out).toContain("<cwd>\n/work\n</cwd>")
  expect(out).not.toContain("<cwd>\n/anchor\n</cwd>")
  expect(out).toEndWith("post")
})

test("publishes the window option and refreshes the status line", () => {
  const calls: string[][] = []
  const push = (a: string[]) => calls.push(a)
  publishTmuxWorkdir("/w", { TMUX: "1", TMUX_PANE: "%3" }, push, true)
  publishTmuxWorkdir(undefined, { TMUX: "1", TMUX_PANE: "%3" }, push, true)
  publishTmuxWorkdir("/w", {}, push, true)
  publishTmuxWorkdir("/w", { TMUX: "1", TMUX_PANE: "%3" }, push, false)
  expect(calls).toEqual([
    ["set-option", "-wq", "-t", "%3", TMUX_WORKDIR_OPTION, "/w", ";", "refresh-client", "-S"],
    ["set-option", "-wqu", "-t", "%3", TMUX_WORKDIR_OPTION, ";", "refresh-client", "-S"],
  ])
})

test("resolveToolPath strips one leading @ and keeps whitespace", () => {
  expect(resolveToolPath("/w", "@src/a.ts")).toBe("/w/src/a.ts")
  expect(resolveToolPath("/w", "@/abs")).toBe("/abs")
  expect(resolveToolPath("/w", "@@x")).toBe("/w/@x")
  expect(resolveToolPath("/w", " a ")).toBe("/w/ a ")
  expect(resolveToolPath("/w", "@~/x")).toBe(`${homedir()}/x`)
})
