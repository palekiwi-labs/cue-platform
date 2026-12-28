import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { natsServerBin, startJetStreamServer, type TestServer } from "../nats/test-server"
import { endTurn } from "./hook"
import { openOrchestration, type Orchestration } from "./infra"
import { ThreadBusy, turnArgv, type LaunchConfig } from "./launch"
import { readRecord } from "./records"
import { makeWorktree, turnConsumer, uniqueTask } from "./test-helpers"
import { createThread, listThreads, sendTurn, TaskHasThread, type ThreadOps } from "./threads"
import { WorktreeInvalid } from "./worktree"
import type { TurnEndedEvent } from "./schema"

describe.skipIf(!natsServerBin)("thread operations", () => {
  let server: TestServer
  let orch: Orchestration
  let config: LaunchConfig
  const role = "unit"
  const worktree = makeWorktree("feature/x")

  beforeAll(async () => {
    server = await startJetStreamServer()
    orch = await openOrchestration({ url: server.url, domain: undefined })
    config = {
      root: join(mkdtempSync(join(tmpdir(), "thread-ops-")), "state"),
      nats: { url: server.url, domain: undefined },
      piPath: "/bin/pi",
      piArgs: ["--append-system-prompt", "/p/thread.md"],
      hookCommand: ["/bin/bun", "/src/hook-cli.ts"],
      env: { PATH: "/bin", SECRET: "no" },
    }
  })

  afterAll(async () => {
    await orch?.close()
    await server?.stop()
  })

  test("a failed systemd-run sets the record back to idle and rethrows", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => { throw Object.assign(new Error("x"), { stderr: "boom" }) } }
    await expect(createThread(ops, { role: "failed", task: uniqueTask(), worktree, prompt: "p" })).rejects.toThrow("boom")
    expect(await listThreads({ orch }, "failed")).toEqual([])
  })

  test("a running thread refuses a second turn", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const { record } = await createThread(ops, { role, task: uniqueTask(), worktree, prompt: "p" })
    await expect(sendTurn(ops, record.id, "again")).rejects.toBeInstanceOf(ThreadBusy)
  })

  test("lazy check ends a running record whose unit vanished, once", async () => {
    let clock = Date.now()
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => false, now: () => clock }
    const { record, runId } = await createThread(ops, { role: "lazy", task: uniqueTask(), worktree, prompt: "p" })
    clock += 60_000
    const listed = await listThreads(ops, "lazy")
    expect(listed[0]!.state).toBe("idle")
    expect(listed[0]!.last?.outcome).toBe("vanished")
    await listThreads(ops, "lazy")
    const consumer = await turnConsumer(orch, record.task)
    const msg = await consumer.next({ expires: 2_000 })
    expect(msg!.json<TurnEndedEvent>().runId).toBe(runId)
    expect(await consumer.next({ expires: 1_000 })).toBeNull()
    expect((await readRecord(orch.kv, record.id))!.record.turns).toBe(1)
  })

  test("a failed publish leaves the record running for a later end", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const { record, runId } = await createThread(ops, { role: "pubfail", task: uniqueTask(), worktree, prompt: "p" })
    const broken = { publish: () => Promise.reject(new Error("no route")) } as unknown as typeof orch.js
    const derive = () => ({ outcome: "done" as const, note: "" })
    await expect(endTurn(orch.kv, broken, record.id, runId, { derive, evidence: null, publishAttempts: 1 })).rejects.toThrow("no route")
    expect((await readRecord(orch.kv, record.id))!.record.state).toBe("running")
    expect((await endTurn(orch.kv, orch.js, record.id, runId, { derive, evidence: null }))?.outcome).toBe("done")
    expect((await readRecord(orch.kv, record.id))!.record.state).toBe("idle")
  })

  test("a freshly claimed turn is not ended as vanished", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => false }
    await createThread(ops, { role: "grace", task: uniqueTask(), worktree, prompt: "p" })
    expect((await listThreads(ops, "grace"))[0]!.state).toBe("running")
  })

  test("argv forwards only allowlisted env and quotes the hook", () => {
    const argv = turnArgv(config, { threadId: "t1", runId: "r1", session: 3, cwd: "/w", prompt: "go $HOME", timeoutSec: 5 })
    expect(argv).toContain("--setenv=PATH")
    expect(argv.some((a) => a.includes("SECRET"))).toBe(false)
    expect(argv).toContain("--setenv=CUE_NATS_JS_DOMAIN=")
    expect(argv.find((a) => a.startsWith("--property=ExecStopPost="))).toContain('"/bin/bun" "/src/hook-cli.ts" "t1" "r1"')
    expect(argv.at(-1)).toBe("go $HOME")
    expect(argv.at(-2)).toBe("--")
    expect(argv[argv.indexOf("--session-id") + 1]).toBe("t1-s3")
  })

  test("the record carries task, worktree, branch and session; the prompt is built from the task", async () => {
    const prompts: string[] = []
    const ops: ThreadOps = { orch, config, launchUnit: (argv) => { prompts.push(argv.at(-1)!) }, unitExists: () => true }
    const task = uniqueTask()
    // A trailing slash still resolves to the worktree root.
    const { record } = await createThread(ops, { role: "fields", task, worktree: `${worktree}/`, prompt: "extra" })
    expect(record).toMatchObject({ v: 2, task, cwd: worktree, branch: "feature/x", session: 1, role: "fields" })
    expect(prompts[0]).toContain(`Your task is ${task}`)
    expect(prompts[0]).toContain("--context org/repo/ctx")
    expect(prompts[0]).toContain("(branch feature/x)")
    expect(prompts[0]!.endsWith("\n\nextra")).toBe(true)
  })

  test("a second thread for the same task is refused, naming the first", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const task = uniqueTask()
    const { record } = await createThread(ops, { role: "dup", task, worktree })
    const again = createThread(ops, { role: "dup", task, worktree: makeWorktree() })
    await expect(again).rejects.toBeInstanceOf(TaskHasThread)
    await expect(createThread(ops, { role: "dup", task, worktree })).rejects.toThrow(record.id)
    expect(await listThreads({ orch }, "dup")).toHaveLength(1)
    await expect(createThread(ops, { role: "other", task, worktree })).rejects.toThrow("coordinator dup")
  })

  test("records of an older schema are ignored", async () => {
    await orch.kv.put("oldthread", JSON.stringify({ v: 1, id: "oldthread", role: "old", cwd: "/tmp", title: "t" }))
    expect(await readRecord(orch.kv, "oldthread")).toBeNull()
    expect(await listThreads({ orch }, "old")).toEqual([])
  })

  test("a task can start again after its first start failed", async () => {
    const task = uniqueTask()
    const failing: ThreadOps = { orch, config, launchUnit: () => { throw new Error("x") } }
    await expect(createThread(failing, { role: "retry", task, worktree })).rejects.toThrow()
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    expect((await createThread(ops, { role: "retry", task, worktree })).record.task).toBe(task)
  })

  test("refuses a bad task address, a missing directory, a non-worktree and a detached head", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {} }
    await expect(createThread(ops, { role: "bad", task: "org/repo/ctx/plan/x.md", worktree })).rejects.toThrow("not a task address")
    await expect(createThread(ops, { role: "bad", task: uniqueTask(), worktree: "/nonexistent/wt" })).rejects.toBeInstanceOf(WorktreeInvalid)
    const plain = mkdtempSync(join(tmpdir(), "not-wt-"))
    await expect(createThread(ops, { role: "bad", task: uniqueTask(), worktree: plain })).rejects.toThrow("not a git worktree")
    const sub = join(makeWorktree(), "sub")
    mkdirSync(sub)
    await expect(createThread(ops, { role: "bad", task: uniqueTask(), worktree: sub })).rejects.toThrow("not the root")
    const detached = makeWorktree()
    execFileSync("git", ["-C", detached, "checkout", "-q", "--detach"])
    await expect(createThread(ops, { role: "bad", task: uniqueTask(), worktree: detached })).rejects.toThrow("no branch")
    expect(await listThreads({ orch }, "bad")).toEqual([])
  })

  test("a newSession send starts a new session with the task prompt", async () => {
    const argvs: string[][] = []
    let clock = Date.now()
    const ops: ThreadOps = { orch, config, launchUnit: (argv) => { argvs.push(argv) }, unitExists: () => true, now: () => clock }
    const task = uniqueTask()
    const { record, runId } = await createThread(ops, { role: "fresh", task, worktree })
    await endTurn(orch.kv, orch.js, record.id, runId, { derive: () => ({ outcome: "done", note: "" }), evidence: null })
    clock += 1
    const { record: next } = await sendTurn(ops, record.id, "go on", { newSession: true })
    expect(next.session).toBe(2)
    const argv = argvs[1]!
    expect(argv[argv.indexOf("--session-id") + 1]).toBe(`${record.id}-s2`)
    expect(argv.at(-1)).toContain(`Your task is ${task}`)
    expect(argv.at(-1)!.endsWith("go on")).toBe(true)
  })

  test("a failed newSession start keeps the old session", async () => {
    const task = uniqueTask()
    const ok: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const { record, runId } = await createThread(ok, { role: "freshfail", task, worktree })
    await endTurn(orch.kv, orch.js, record.id, runId, { derive: () => ({ outcome: "done", note: "" }), evidence: null })
    const failing: ThreadOps = { ...ok, launchUnit: () => { throw new Error("x") } }
    await expect(sendTurn(failing, record.id, "p", { newSession: true })).rejects.toThrow()
    expect((await readRecord(orch.kv, record.id))!.record).toMatchObject({ state: "idle", session: 1 })
  })

  test("a turn records its start head; the hook stores report and facts on the event and the record", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const task = uniqueTask()
    const { record, runId } = await createThread(ops, { role: "facts", task, worktree })
    const head = execFileSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    expect((await readRecord(orch.kv, record.id))?.record.run?.startHead).toBe(head)
    const report = { status: "waiting" as const, summary: "s", questions: ["q?"], blockers: [] }
    const facts = { head, commits: ["abc c"], dirty: false, artifacts: ["org/repo/ctx/note/n.md"] }
    const event = await endTurn(orch.kv, orch.js, record.id, runId, {
      derive: () => ({ outcome: "waiting", note: "s", report }),
      facts: (r) => (expect(r.run?.startHead).toBe(head), facts),
      evidence: null,
    })
    expect(event).toMatchObject({ report, facts })
    expect((await readRecord(orch.kv, record.id))?.record.last).toMatchObject({ report, facts })
  })
})
