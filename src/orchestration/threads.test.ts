import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { natsServerBin, startJetStreamServer, type TestServer } from "../nats/test-server"
import { endTurn } from "./hook"
import { openOrchestration, type Orchestration } from "./infra"
import { ThreadBusy, turnArgv, type LaunchConfig } from "./launch"
import { readRecord } from "./records"
import { turnConsumer } from "./test-helpers"
import { createThread, listThreads, sendTurn, type ThreadOps } from "./threads"
import type { TurnEndedEvent } from "./schema"

describe.skipIf(!natsServerBin)("thread operations", () => {
  let server: TestServer
  let orch: Orchestration
  let config: LaunchConfig
  const role = "unit"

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
    await expect(createThread(ops, { role: "failed", cwd: "/tmp", title: "t", prompt: "p" })).rejects.toThrow("boom")
    expect(await listThreads({ orch }, "failed")).toEqual([])
  })

  test("a running thread refuses a second turn", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const { record } = await createThread(ops, { role, cwd: "/tmp", title: "t", prompt: "p" })
    await expect(sendTurn(ops, record.id, "again")).rejects.toBeInstanceOf(ThreadBusy)
  })

  test("lazy check ends a running record whose unit vanished, once", async () => {
    let clock = Date.now()
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => false, now: () => clock }
    const { record, runId } = await createThread(ops, { role: "lazy", cwd: "/tmp", title: "t", prompt: "p" })
    clock += 60_000
    const listed = await listThreads(ops, "lazy")
    expect(listed[0]!.state).toBe("idle")
    expect(listed[0]!.last?.outcome).toBe("vanished")
    await listThreads(ops, "lazy")
    const consumer = await turnConsumer(orch, "lazy", record.id)
    const msg = await consumer.next({ expires: 2_000 })
    expect(msg!.json<TurnEndedEvent>().runId).toBe(runId)
    expect(await consumer.next({ expires: 1_000 })).toBeNull()
    expect((await readRecord(orch.kv, record.id))!.record.turns).toBe(1)
  })

  test("a failed publish leaves the record running for a later end", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => true }
    const { record, runId } = await createThread(ops, { role: "pubfail", cwd: "/tmp", title: "t", prompt: "p" })
    const broken = { publish: () => Promise.reject(new Error("no route")) } as unknown as typeof orch.js
    const derive = () => ({ outcome: "done" as const, note: "" })
    await expect(endTurn(orch.kv, broken, record.id, runId, { derive, evidence: null, publishAttempts: 1 })).rejects.toThrow("no route")
    expect((await readRecord(orch.kv, record.id))!.record.state).toBe("running")
    expect((await endTurn(orch.kv, orch.js, record.id, runId, { derive, evidence: null }))?.outcome).toBe("done")
    expect((await readRecord(orch.kv, record.id))!.record.state).toBe("idle")
  })

  test("a freshly claimed turn is not ended as vanished", async () => {
    const ops: ThreadOps = { orch, config, launchUnit: () => {}, unitExists: () => false }
    await createThread(ops, { role: "grace", cwd: "/tmp", title: "t", prompt: "p" })
    expect((await listThreads(ops, "grace"))[0]!.state).toBe("running")
  })

  test("argv forwards only allowlisted env and quotes the hook", () => {
    const argv = turnArgv(config, { threadId: "t1", runId: "r1", cwd: "/w", prompt: "go $HOME", timeoutSec: 5 })
    expect(argv).toContain("--setenv=PATH")
    expect(argv.some((a) => a.includes("SECRET"))).toBe(false)
    expect(argv).toContain("--setenv=CUE_NATS_JS_DOMAIN=")
    expect(argv.find((a) => a.startsWith("--property=ExecStopPost="))).toContain('"/bin/bun" "/src/hook-cli.ts" "t1" "r1"')
    expect(argv.at(-1)).toBe("go $HOME")
    expect(argv.at(-2)).toBe("--")
    expect(argv).toContain("--session-id")
  })
})
