import { describe, expect, test } from "bun:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { MOVED_EVENT, movedAddress, registerSessionMove, relinkTarget } from "./session-move"

const ctxA = "o/r/a"
const ctxB = "o/r/b"

describe("relinkTarget", () => {
  test("prefix needs a segment boundary", () => {
    expect(movedAddress("o/r/a-two", ctxA, ctxB)).toBeUndefined()
    expect(movedAddress(`${ctxA}/task/t.md`, ctxA, ctxB)).toBe(`${ctxB}/task/t.md`)
  })

  test("context move carries the task along", () => {
    const moved = { kind: "context" as const, old: ctxA, new: ctxB }
    expect(relinkTarget(ctxA, `${ctxA}/task/t.md`, moved)).toEqual({ context: ctxB, task: `${ctxB}/task/t.md` })
    expect(relinkTarget(ctxA, undefined, moved)).toEqual({ context: ctxB })
    expect(relinkTarget("o/r/c", undefined, moved)).toBeUndefined()
  })

  test("artifact move relinks only the active task", () => {
    const moved = { kind: "artifact" as const, old: `${ctxA}/task/t.md`, new: `${ctxB}/task/u.md` }
    expect(relinkTarget(ctxA, `${ctxA}/task/t.md`, moved)).toEqual({ context: ctxB, task: `${ctxB}/task/u.md` })
    expect(relinkTarget(ctxA, `${ctxA}/task/other.md`, moved)).toBeUndefined()
    expect(relinkTarget(ctxA, undefined, { ...moved, new: `${ctxB}/note/u.md` })).toBeUndefined()
    expect(relinkTarget(ctxA, `${ctxA}/task/t.md`, { ...moved, new: `${ctxB}/note/u.md` })).toEqual({ context: ctxA, task: null })
  })
})

test("a linked session follows its context and tells the agent", () => {
  const entries: { type: string; customType: string; data: unknown }[] = [
    { type: "custom", customType: "cue-context", data: { address: ctxA } },
    { type: "custom", customType: "cue-session-task", data: { address: `${ctxA}/task/t.md` } },
  ]
  const handlers = new Map<string, Function>()
  const bus = new Map<string, (d: unknown) => void>()
  const linked: unknown[] = []
  const pi = {
    on: (n: string, fn: Function) => handlers.set(n, fn),
    appendEntry: (customType: string, data: unknown) => entries.push({ type: "custom", customType, data }),
    setSessionName: () => {},
    exec: async () => ({ stdout: "", stderr: "", code: 0, killed: false }),
    events: {
      on: (n: string, fn: (d: unknown) => void) => { bus.set(n, fn); return () => bus.delete(n) },
      emit: (n: string, d: unknown) => { if (n === "cue:context-linked") linked.push(d); bus.get(n)?.(d) },
    },
  } as unknown as ExtensionAPI
  const env: NodeJS.ProcessEnv = {}
  registerSessionMove(pi, env)
  handlers.get("session_start")!({}, { hasUI: false, sessionManager: { getBranch: () => entries } })
  const notes: string[] = []
  bus.get(MOVED_EVENT)!({ kind: "context", old: ctxA, new: ctxB, note: (l: string) => notes.push(l) })
  expect(entries.slice(2).map(e => e.data)).toEqual([{ address: ctxB }, { address: `${ctxB}/task/t.md` }])
  expect(linked).toEqual([{ address: ctxB }])
  expect(notes).toEqual([`[cue] session relinked after move: ${ctxB}, active task ${ctxB}/task/t.md`])
  expect(env.CUE_CONTEXT).toBe(ctxB)
  expect(env.CUE_TASK).toBe(`${ctxB}/task/t.md`)
  bus.get(MOVED_EVENT)!({ kind: "context", old: "o/r/zzz", new: "o/r/y", note: (l: string) => notes.push(l) })
  expect(notes.length).toBe(1)
})
