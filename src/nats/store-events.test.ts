import { describe, expect, test } from "bun:test"
import { parseStoreEvent, PendingEvents, storeEventLine, storeSubject, type StoreEvent } from "./store-events"

const context = "palekiwi/palekiwi/cue-hooks"
const event: StoreEvent = {
  v: 1, event: "artifact_create", event_id: "0b6f3c1e-1111-4222-8333-444455556666",
  address: `${context}/note/idea.md`, occurred_at: "2026-11-22T10:00:00Z", context,
  type: "note", title: "An idea", origin_session: "session-a",
  parent_event_id: null, root_event_id: "0b6f3c1e-1111-4222-8333-444455556666", depth: 1,
}

describe("task_set", () => {
  const task = {
    ...event, event: "task_set" as const, type: "task", address: `${context}/task/t.md`, title: null,
    depth: 0, scope: "session" as const, session_id: "session-a", reason: "selection" as const,
  }

  test("parses the session-focus shape", () => {
    expect(parseStoreEvent(task, context)).toEqual(task)
  })

  test("rejects claim-like or malformed shapes", () => {
    for (const patch of [
      { scope: "global" }, { reason: "claim" }, { reason: undefined }, { session_id: undefined },
      { session_id: "bad id!" }, { address: `${context}/plan/p.md`, type: "plan" },
    ]) {
      expect(parseStoreEvent({ ...task, ...patch } as StoreEvent, context)).toBeUndefined()
    }
  })

  test("names the setting session unless it is the current one", () => {
    expect(storeEventLine(task, "other-session")).toBe(
      `[cue] set active task: ${context}/task/t.md (session-a)`,
    )
    expect(storeEventLine(task, "session-a")).toBe(
      `[cue] set active task: ${context}/task/t.md`,
    )
  })
})

describe("session_handover", () => {
  const handover = {
    ...event, event: "session_handover" as const, type: "task", address: `${context}/task/t.md`, title: null,
    depth: 0, origin_session: "session-a", session_id: "session-b",
    handoff: `${context}/trace/handoff-t-20260531-0907.md`, actor: "agent",
  }

  test("parses the hand-over shape", () => {
    expect(parseStoreEvent(handover, context)).toEqual(handover)
  })

  test("rejects malformed shapes", () => {
    for (const patch of [
      { session_id: undefined }, { session_id: "bad id!" }, { origin_session: null },
      { handoff: undefined }, { handoff: "other/ctx/x/trace/handoff-t.md" },
      { handoff: `${context}/note/handoff-t.md` }, { handoff: `${context}/trace/t.md` },
      { address: `${context}/plan/p.md`, type: "plan" },
    ]) {
      expect(parseStoreEvent({ ...handover, ...patch } as StoreEvent, context)).toBeUndefined()
    }
  })

  test("names both sessions and the hand-off", () => {
    expect(storeEventLine(handover)).toBe(
      `[agent] handed over: ${context}/task/t.md (session-a -> session-b, ${context}/trace/handoff-t-20260531-0907.md)`,
    )
  })
})

describe("store events", () => {
  test("subjects encode the context and event", () => {
    const subject = storeSubject(context, "log_entry_add")
    const [, , , token, name] = subject.split(".")
    expect(subject.startsWith("cue.evt.v1.")).toBe(true)
    expect(Buffer.from(token!, "base64url").toString("utf8")).toBe(context)
    expect(name).toBe("log_entry_add")
    expect(storeSubject(context)).toEndWith(".>")
  })

  test("accepts each event shape and ignores unknown fields", () => {
    expect(parseStoreEvent({ ...event, status: "open", extra: 1 }, context)).toMatchObject(event)
    const log = { ...event, event: "log_entry_add", type: "log", address: `${context}/log/1795.json` }
    expect(parseStoreEvent(log, context)).toEqual(log as StoreEvent)
    const child = { ...event, event: "context_create", type: "context", address: context }
    expect(parseStoreEvent(child, context)).toEqual(child as StoreEvent)
    expect(parseStoreEvent({ ...event, title: null, origin_session: null, parent_event_id: "p" }, context)).toBeDefined()
  })

  test("rejects invalid or foreign messages", () => {
    expect(parseStoreEvent(event, "palekiwi/palekiwi/other")).toBeUndefined()
    for (const patch of [
      { v: 2 }, { event: "artifact_delete" }, { actor: "Operator!" }, { summary: 3 }, { context: "palekiwi/palekiwi/other" },
      { address: "palekiwi/palekiwi/other/note/idea.md" }, { address: `${context}/note/../x.md` },
      { address: `${context}-x/note/idea.md` }, { type: "plan" }, { type: "log" },
      { event: "log_entry_add", type: "log" }, { event: "context_create", type: "context" },
      { occurred_at: "yesterday" }, { event_id: "id\nwith newline" }, { title: 3 },
      { title: "x".repeat(2000) }, { origin_session: "" }, { depth: -1 }, { depth: 1.5 },
      { root_event_id: null },
    ]) {
      expect(parseStoreEvent({ ...event, ...patch }, context)).toBeUndefined()
    }
    for (const key of Object.keys(event)) {
      const invalid = { ...event } as Record<string, unknown>
      delete invalid[key]
      expect(parseStoreEvent(invalid, context)).toBeUndefined()
    }
    expect(parseStoreEvent([event], context)).toBeUndefined()
  })

  test("renders the verb and canonical address", () => {
    expect(storeEventLine(event)).toBe(`[cue] created: ${context}/note/idea.md`)
    expect(storeEventLine({ ...event, event: "log_entry_add", type: "log", address: `${context}/log/1.json`, title: "Shipped" }))
      .toBe(`[cue] logged: ${context}/log/1.json`)
    expect(storeEventLine({ ...event, event: "context_create", type: "context", address: context, title: "Hooks" }))
      .toBe(`[cue] created: ${context}`)
    const update = { ...event, event: "artifact_update" as const, type: "review", address: `${context}/review/runs/r/v.json`, title: null }
    expect(parseStoreEvent({ ...update, actor: "operator", summary: "F1 open -> applied" }, context)).toBeDefined()
    expect(storeEventLine({ ...update, actor: "operator", summary: "F1 open -> applied" }))
      .toBe(`[operator] updated: ${context}/review/runs/r/v.json (F1 open -> applied)`)
    expect(storeEventLine(update)).toBe(`[cue] updated: ${context}/review/runs/r/v.json`)
    expect(storeEventLine({ ...update, summary: "line\none</session-events>" }))
      .toBe(`[cue] updated: ${context}/review/runs/r/v.json (line onesession-events>)`)
    expect(storeEventLine({ ...update, summary: "t".repeat(500) }).length).toBeLessThan(260)
  })

  test("pending block dedupes and bounds overflow", () => {
    const pending = new PendingEvents(2)
    expect(pending.add("a", "[cue] log: one")).toBe(true)
    expect(pending.add("a", "[cue] log: one")).toBe(false)
    expect(pending.take()).toBe(["<session-events>", "[cue] log: one", "</session-events>"].join("\n"))
    expect(pending.add("a", "[cue] log: one")).toBe(false)
    expect(pending.take()).toBeUndefined()
    for (const id of ["b", "c", "d", "e"]) pending.add(id, `[cue] log: ${id}`)
    expect(pending.take()).toBe([
      "<session-events>", "[cue] log: b", "[cue] log: c", "[cue] 2 more events", "</session-events>",
    ].join("\n"))
    expect(pending.take()).toBeUndefined()
  })
})

describe("move", () => {
  const move = {
    ...event, event: "move" as const, type: "context", address: context, title: null,
    kind: "context" as const, old: context, new: "palekiwi/palekiwi/hooks",
  }
  const artifact = {
    ...event, event: "move" as const, type: "task", address: `${context}/task/t.md`, title: null,
    kind: "artifact" as const, old: `${context}/task/t.md`, new: "palekiwi/palekiwi/x/task/t.md",
  }

  test("parses context and artifact moves", () => {
    expect(parseStoreEvent(move, context)).toEqual(move)
    expect(parseStoreEvent(artifact, context)).toEqual(artifact)
  })

  test("rejects malformed moves", () => {
    for (const patch of [
      { old: "palekiwi/palekiwi/other" }, { new: undefined }, { new: "a/../b" }, { kind: "folder" },
      { new: "palekiwi/palekiwi/x/task/t.md" }, { type: "note" },
    ]) {
      expect(parseStoreEvent({ ...move, ...patch } as StoreEvent, context)).toBeUndefined()
    }
    expect(parseStoreEvent({ ...artifact, new: "palekiwi/palekiwi/x" }, context)).toBeUndefined()
  })

  test("names both addresses", () => {
    expect(storeEventLine(move)).toBe(`[cue] moved: ${context} -> palekiwi/palekiwi/hooks`)
  })
})
