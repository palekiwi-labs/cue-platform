import { describe, expect, test } from "bun:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { buildHandoverEvent, registerHandoverPublisher } from "./handover-events"
import { parseStoreEvent, storeSubject } from "./store-events"

const data = {
  task: "o/r/c/task/t.md",
  handoff: "o/r/c/trace/handoff-t-20260531-0907.md",
  from: "s-old",
  to: "s-new",
  actor: "agent",
}

describe("buildHandoverEvent", () => {
  test("names the task, both sessions and the hand-off", () => {
    const e = buildHandoverEvent(data, new Date("2026-01-01T00:00:00Z"), "id1")
    expect(e).toEqual({
      v: 1, event: "session_handover", event_id: "id1", address: "o/r/c/task/t.md",
      occurred_at: "2026-01-01T00:00:00.000Z", context: "o/r/c", type: "task", title: null,
      origin_session: "s-old", parent_event_id: null, root_event_id: "id1", depth: 0,
      session_id: "s-new", handoff: "o/r/c/trace/handoff-t-20260531-0907.md", actor: "agent",
    })
    expect(parseStoreEvent(e, "o/r/c")).toBeDefined()
  })

  test("omits the actor when not given", () => {
    const { actor: _, ...rest } = data
    expect(buildHandoverEvent(rest)).not.toHaveProperty("actor")
  })
})

describe("registerHandoverPublisher", () => {
  test("publishes valid events to the task's context subject, nothing locally", () => {
    const handlers = new Map<string, (data: unknown) => void>()
    const emitted: string[] = []
    const started: boolean[] = []
    const publishes: { subject: string; data: unknown }[] = []
    const pi = {
      on: (name: string, fn: (data: unknown) => void) => handlers.set(name, fn),
      events: {
        on: (name: string, fn: (data: unknown) => void) => {
          handlers.set(`event:${name}`, fn)
          return () => handlers.delete(`event:${name}`)
        },
        emit: (name: string, payload: unknown) => {
          emitted.push(name)
          handlers.get(`event:${name}`)?.(payload)
        },
      },
    } as unknown as ExtensionAPI
    registerHandoverPublisher(
      pi,
      () => ({
        start: () => { started.push(true) },
        publish: (subject: string, payload: unknown) => { publishes.push({ subject, data: payload }); return true },
        close: async () => {},
        state: () => "idle",
      }) as never,
    )
    expect(started).toHaveLength(1)
    pi.events.emit("cue:session-handover", data)
    pi.events.emit("cue:session-handover", { ...data, to: "bad id!" })
    expect(publishes).toHaveLength(1)
    expect(publishes[0]!.subject).toBe(storeSubject("o/r/c", "session_handover"))
    expect(publishes[0]!.data).toMatchObject({ session_id: "s-new", origin_session: "s-old" })
    expect(emitted).toEqual(["cue:session-handover", "cue:session-handover"])
  })
})
