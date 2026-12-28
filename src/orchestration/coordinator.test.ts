import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { natsServerBin, startJetStreamServer, waitFor, type TestServer } from "../nats/test-server"
import {
  formatEvents,
  SessionFollower,
  SessionFollowController,
  sessionFilters,
  subscribeTask,
  unsubscribeTask,
} from "./coordinator"
import { publishWithRetry } from "./hook"
import { openOrchestration, type Orchestration } from "./infra"
import { taskFilter, turnSubject, type TurnEndedEvent } from "./schema"
import { uniqueTask } from "./test-helpers"

const THREAD = "t"

function event(task: string, runId: string): TurnEndedEvent {
  return {
    v: 1, type: "turn.ended", role: "r", task, threadId: THREAD, runId, session: 1, outcome: "done", note: "n", endedAt: 0, evidence: null,
  }
}

let sessionSeq = 0
const newSession = () => `sess-${Date.now()}-${sessionSeq++}`

describe.skipIf(!natsServerBin)("session subscriptions", () => {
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

  async function follow(sessionId: string, got: TurnEndedEvent[], debounce = 100) {
    const f = new SessionFollower(orch, sessionId, (e) => { got.push(...e) }, debounce)
    await f.start()
    return f
  }

  test("task subjects use base64url tokens, so dots stay inside one token", () => {
    const subject = turnSubject("my.org/repo.js/ctx/task/fix.it.md")
    expect(subject.split(".")).toHaveLength(6)
    expect(taskFilter("o/r/c/task/x.md").endsWith(".*")).toBe(true)
  })

  test("every subscribed session gets its own copy; others get nothing", async () => {
    const task = uniqueTask()
    const [a, b, c] = [newSession(), newSession(), newSession()]
    await subscribeTask(orch, a, task)
    await subscribeTask(orch, b, task)
    await subscribeTask(orch, c, uniqueTask())
    const [gotA, gotB, gotC]: TurnEndedEvent[][] = [[], [], []]
    const followers = [await follow(a, gotA), await follow(b, gotB), await follow(c, gotC)]
    await publishWithRetry(orch.js, event(task, `r-${a}`))
    await waitFor(() => gotA.length === 1 && gotB.length === 1, 10_000)
    await Bun.sleep(500)
    for (const f of followers) await f.stop()
    expect(gotC).toEqual([])
  }, 20_000)

  test("a session has no consumer until it subscribes, and loses it with its last task", async () => {
    const s = newSession()
    const [t1, t2] = [uniqueTask(), uniqueTask()]
    expect(await sessionFilters(orch, s)).toBeNull()
    expect(await subscribeTask(orch, s, t1)).toBe(true)
    expect(await subscribeTask(orch, s, t1)).toBe(false)
    await subscribeTask(orch, s, t2)
    expect(await sessionFilters(orch, s)).toEqual([taskFilter(t1), taskFilter(t2)])
    expect(await unsubscribeTask(orch, s, t1)).toEqual([taskFilter(t2)])
    expect(await unsubscribeTask(orch, s, t2)).toBeNull()
    expect(await sessionFilters(orch, s)).toBeNull()
  })

  test("events of a task added later reach the running follower", async () => {
    const s = newSession()
    const [t1, t2] = [uniqueTask(), uniqueTask()]
    await subscribeTask(orch, s, t1)
    const got: TurnEndedEvent[] = []
    const f = await follow(s, got)
    await subscribeTask(orch, s, t2)
    await publishWithRetry(orch.js, event(t2, `r2-${s}`))
    await waitFor(() => got.length === 1, 10_000)
    await f.stop()
    expect(got[0]!.task).toBe(t2)
  }, 20_000)

  test("older events of a task added later are not replayed", async () => {
    const s = newSession()
    const [t1, t2] = [uniqueTask(), uniqueTask()]
    await subscribeTask(orch, s, t1)
    await publishWithRetry(orch.js, event(t2, `old-${s}`))
    await subscribeTask(orch, s, t2)
    await publishWithRetry(orch.js, event(t2, `new-${s}`))
    const got: TurnEndedEvent[] = []
    const f = await follow(s, got)
    await waitFor(() => got.length >= 1, 10_000)
    await Bun.sleep(500)
    await f.stop()
    expect(got.map((e) => e.runId)).toEqual([`new-${s}`])
  }, 20_000)

  test("a task subscribed again while the follower runs skips events from before", async () => {
    const s = newSession()
    const [keep, again] = [uniqueTask(), uniqueTask()]
    await subscribeTask(orch, s, keep)
    await subscribeTask(orch, s, again)
    const got: TurnEndedEvent[] = []
    const f = await follow(s, got)
    await unsubscribeTask(orch, s, again)
    await publishWithRetry(orch.js, event(again, `gap-${s}`))
    await subscribeTask(orch, s, again)
    await publishWithRetry(orch.js, event(again, `after-${s}`))
    await waitFor(() => got.length >= 1, 10_000)
    await Bun.sleep(500)
    await f.stop()
    expect(got.map((e) => e.runId)).toEqual([`after-${s}`])
  }, 20_000)

  test("four threads ending together are delivered as one injection", async () => {
    const s = newSession()
    const tasks = [uniqueTask(), uniqueTask(), uniqueTask(), uniqueTask()]
    for (const t of tasks) await subscribeTask(orch, s, t)
    const batches: TurnEndedEvent[][] = []
    const f = new SessionFollower(orch, s, (e) => { batches.push(e) }, 300)
    await f.start()
    await Promise.all(tasks.map((t, i) => publishWithRetry(orch.js, event(t, `four-${s}-${i}`))))
    await waitFor(() => batches.length > 0, 10_000)
    await Bun.sleep(600)
    await f.stop()
    expect(batches).toHaveLength(1)
    expect(batches[0]!).toHaveLength(4)
  }, 20_000)

  test("a turn ending while the session is closed reaches it on resume", async () => {
    const s = newSession()
    const task = uniqueTask()
    await subscribeTask(orch, s, task)
    await publishWithRetry(orch.js, event(task, `resume-${s}`))
    const got: TurnEndedEvent[] = []
    const f = await follow(s, got)
    await waitFor(() => got.length === 1, 10_000)
    await f.stop()
  }, 20_000)

  test("events whose delivery failed stay unacked for the resumed session", async () => {
    const s = newSession()
    const task = uniqueTask()
    await subscribeTask(orch, s, task)
    const failing = new SessionFollower(orch, s, () => { throw new Error("session gone") }, 100)
    await failing.start()
    await publishWithRetry(orch.js, event(task, `unacked-${s}`))
    await Bun.sleep(1_000)
    await failing.stop()
    const got: TurnEndedEvent[] = []
    const next = await follow(s, got)
    await waitFor(() => got.length === 1, 25_000)
    await next.stop()
  }, 30_000)

  test("a run marked delivered is not delivered again", async () => {
    const s = newSession()
    const task = uniqueTask()
    await subscribeTask(orch, s, task)
    const got: TurnEndedEvent[] = []
    const f = await follow(s, got)
    f.markDelivered(`seen-${s}`)
    await publishWithRetry(orch.js, event(task, `seen-${s}`))
    await publishWithRetry(orch.js, event(task, `other-${s}`))
    await waitFor(() => got.length >= 1, 10_000)
    await Bun.sleep(500)
    await f.stop()
    expect(got.map((e) => e.runId)).toEqual([`other-${s}`])
  }, 20_000)

  test("a session switch follows only a session that has a consumer", async () => {
    const got: TurnEndedEvent[] = []
    const following = new SessionFollowController(async () => orch, (e) => { got.push(...e) }, 100)
    const [subscribed, fresh] = [newSession(), newSession()]
    const task = uniqueTask()
    await following.subscribe(subscribed, task)
    expect(following.current?.sessionId).toBe(subscribed)
    expect(await following.switchTo(fresh)).toBeNull()
    expect(following.current).toBeUndefined()
    await publishWithRetry(orch.js, event(task, `switch-${subscribed}`))
    await Bun.sleep(500)
    expect(got).toEqual([])
    expect(await following.switchTo(subscribed)).toEqual([taskFilter(task)])
    await waitFor(() => got.length === 1, 10_000)
    await following.unsubscribe(subscribed, task)
    expect(following.current).toBeUndefined()
    await following.stop()
  }, 20_000)

  test("formatEvents names outcomes and tasks", () => {
    expect(formatEvents([event("o/r/c/task/fix.md", "x")])).toContain(`${THREAD} (o/r/c/task/fix.md): done: n`)
  })

  test("formatEvents lists questions, blockers and facts", () => {
    const text = formatEvents([{
      ...event("o/r/c/task/fix.md", "x"),
      outcome: "waiting",
      report: { status: "waiting", summary: "n", questions: ["which?"], blockers: ["no key"] },
      facts: { head: "abc", commits: ["abc fix"], dirty: true, artifacts: ["o/r/c/note/a.md"] },
    }])
    for (const line of ["  question: which?", "  blocker: no key", "  head: abc (uncommitted changes), 1 new commit(s)", "    abc fix", "  artifact: o/r/c/note/a.md"]) {
      expect(text).toContain(line)
    }
  })
})
