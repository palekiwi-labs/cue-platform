import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { natsServerBin, startJetStreamServer, waitFor, type TestServer } from "../nats/test-server"
import { formatEvents, RoleFollower } from "./coordinator"
import { publishWithRetry } from "./hook"
import { openOrchestration, type Orchestration } from "./infra"
import type { TurnEndedEvent } from "./schema"

function event(role: string, threadId: string, runId: string): TurnEndedEvent {
  return { v: 1, type: "turn.ended", role, threadId, runId, session: 1, outcome: "done", note: "n", endedAt: 0, evidence: null }
}

describe.skipIf(!natsServerBin)("role follower", () => {
  let server: TestServer
  let orch: Orchestration

  beforeAll(async () => {
    server = await startJetStreamServer()
    orch = await openOrchestration({ url: server.url, domain: undefined })
  })

  afterAll(async () => {
    await orch?.close()
    await server?.stop()
  })

  test("four threads ending together are delivered as one injection", async () => {
    const batches: TurnEndedEvent[][] = []
    const f = new RoleFollower(orch, "four", (e) => { batches.push(e) }, 300)
    await f.start()
    await Promise.all(["a", "b", "c", "d"].map((t) => publishWithRetry(orch.js, event("four", t, `r-${t}`))))
    await waitFor(() => batches.length > 0, 10_000)
    await Bun.sleep(600)
    await f.stop()
    expect(batches).toHaveLength(1)
    expect(batches[0]!.map((e) => e.threadId).sort()).toEqual(["a", "b", "c", "d"])
  }, 20_000)

  test("a turn ending while no coordinator runs reaches the next one", async () => {
    const first = new RoleFollower(orch, "restart", () => {}, 100)
    await first.start()
    await first.stop()
    await publishWithRetry(orch.js, event("restart", "t1", "r1"))
    const got: TurnEndedEvent[] = []
    const second = new RoleFollower(orch, "restart", (e) => { got.push(...e) }, 100)
    await second.start()
    await waitFor(() => got.length === 1, 10_000)
    await second.stop()
    expect(got[0]!.runId).toBe("r1")
  }, 20_000)

  test("events whose delivery failed stay unacked for a successor", async () => {
    const failing = new RoleFollower(orch, "unacked", () => { throw new Error("session gone") }, 100)
    await failing.start()
    await publishWithRetry(orch.js, event("unacked", "t1", "r-unacked"))
    await Bun.sleep(1_000)
    await failing.stop()
    const got: TurnEndedEvent[] = []
    const next = new RoleFollower(orch, "unacked", (e) => { got.push(...e) }, 100)
    await next.start()
    await waitFor(() => got.length === 1, 25_000)
    await next.stop()
    expect(got[0]!.runId).toBe("r-unacked")
  }, 30_000)

  test("duplicate run ids are published once", async () => {
    await publishWithRetry(orch.js, event("dup", "t", "same"))
    await publishWithRetry(orch.js, event("dup", "t", "same"))
    const got: TurnEndedEvent[] = []
    const f = new RoleFollower(orch, "dup", (e) => { got.push(...e) }, 100)
    await f.start()
    await publishWithRetry(orch.js, event("dup", "t", "same"))
    await publishWithRetry(orch.js, event("dup", "t", "other"))
    await waitFor(() => got.length >= 1, 10_000)
    await Bun.sleep(500)
    await f.stop()
    expect(got.map((e) => e.runId)).toEqual(["other"])
  }, 20_000)

  test("formatEvents names outcomes and tasks", () => {
    const text = formatEvents([event("r", "t1", "x")], new Map([["t1", "o/r/c/task/fix.md"]]))
    expect(text).toContain("t1 (o/r/c/task/fix.md): done: n")
  })
})
