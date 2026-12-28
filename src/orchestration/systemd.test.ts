import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeWorktree, turnConsumer, uniqueTask } from "./test-helpers"
import { natsServerBin, startJetStreamServer, waitFor, type TestServer } from "../nats/test-server"
import { openOrchestration, type Orchestration } from "./infra"
import type { LaunchConfig } from "./launch"
import { readRecord } from "./records"
import { createThread, cancelTurn, listThreads, sendTurn, type ThreadOps } from "./threads"
import type { TurnEndedEvent } from "./schema"

// The prompt is the task prompt with the test's word appended, so cases match on the suffix.
const FAKE_PI = `#!/bin/sh
for last; do :; done
case "$last" in
  *done) printf '{"status":"done","summary":"all good"}' > "$CUE_REPORT_PATH" ;;
  *waiting) printf '{"status":"waiting","summary":"which one?","questions":["which one?"]}' > "$CUE_REPORT_PATH" ;;
  *noreport) echo hi ;;
  *crash) kill -9 $$ ;;
  *hang) sleep 60 ;;
esac
`

// Opt-in: the suite starts real systemd user units, which CI and sandboxes may lack.
const enabled = Boolean(process.env.THREAD_SYSTEMD && natsServerBin)

describe.skipIf(!enabled)("turn units under systemd", () => {
  let server: TestServer
  let orch: Orchestration
  let ops: ThreadOps
  const role = `test_${Date.now()}`

  beforeAll(async () => {
    server = await startJetStreamServer()
    orch = await openOrchestration({ url: server.url, domain: undefined })
    const dir = mkdtempSync(join(tmpdir(), "thread-sd-"))
    const pi = join(dir, "pi")
    writeFileSync(pi, FAKE_PI)
    chmodSync(pi, 0o755)
    const config: LaunchConfig = {
      root: join(dir, "state"),
      nats: { url: server.url, domain: undefined },
      piPath: pi,
      piArgs: [],
      hookCommand: [process.execPath, join(import.meta.dir, "hook-main.ts")],
      env: { PATH: process.env.PATH },
    }
    ops = { orch, config }
  })

  afterAll(async () => {
    await orch?.close()
    await server?.stop()
  })

  // nth: position of the wanted turn-ended event in this thread's stream, from 0.
  async function ended(threadId: string, nth = 0): Promise<TurnEndedEvent> {
    const consumer = await turnConsumer(orch, (await readRecord(orch.kv, threadId))!.record.task)
    for (let i = 0; ; i++) {
      const msg = await consumer.next({ expires: 20_000 })
      if (!msg) throw new Error("no turn-ended event")
      if (i === nth) return msg.json<TurnEndedEvent>()
    }
  }

  async function run(prompt: string, timeoutSec?: number) {
    const { record } = await createThread(ops, { role, task: uniqueTask(prompt), worktree: makeWorktree(), prompt, timeoutSec })
    return record.id
  }

  test("normal end with report", async () => {
    const id = await run("done")
    const event = await ended(id)
    expect(event.outcome).toBe("done")
    expect(event.note).toBe("all good")
    const rec = (await readRecord(orch.kv, id))!.record
    expect(rec.state).toBe("idle")
    expect(rec.turns).toBe(1)
  }, 30_000)

  test("missing report", async () => {
    expect((await ended(await run("noreport"))).outcome).toBe("no_report")
  }, 30_000)

  test("crash by kill -9", async () => {
    expect((await ended(await run("crash"))).outcome).toBe("crashed")
  }, 30_000)

  test("timeout", async () => {
    expect((await ended(await run("hang", 2))).outcome).toBe("timed_out")
  }, 30_000)

  test("cancel", async () => {
    const id = await run("hang")
    await Bun.sleep(500)
    await cancelTurn(ops, id)
    expect((await ended(id)).outcome).toBe("cancelled")
  }, 30_000)

  test("send runs the next turn in the same session", async () => {
    const id = await run("waiting")
    expect((await ended(id)).outcome).toBe("waiting")
    // The hook publishes before it sets the record idle.
    await waitFor(async () => (await readRecord(orch.kv, id))!.record.state === "idle", 5_000)
    await sendTurn(ops, id, "done")
    expect((await ended(id, 1)).outcome).toBe("done")
    await waitFor(async () => (await readRecord(orch.kv, id))!.record.turns === 2, 5_000)
  }, 40_000)

  test("a newSession send runs the next turn in a new session", async () => {
    const id = await run("waiting")
    expect((await ended(id)).outcome).toBe("waiting")
    // The hook publishes before it sets the record idle.
    await waitFor(async () => (await readRecord(orch.kv, id))!.record.state === "idle", 5_000)
    await sendTurn(ops, id, "done", { newSession: true })
    const event = await ended(id, 1)
    expect(event.outcome).toBe("done")
    expect(event.session).toBe(2)
    await waitFor(async () => (await readRecord(orch.kv, id))!.record.last?.session === 2, 5_000)
  }, 40_000)

  test("killing the unit is a crash ended by the hook", async () => {
    const id = await run("hang")
    await Bun.sleep(300)
    const rec = (await readRecord(orch.kv, id))!.record
    Bun.spawnSync(["systemctl", "--user", "kill", "--signal=KILL", rec.run!.unit])
    await waitFor(async () => (await readRecord(orch.kv, id))!.record.state === "idle", 15_000)
    expect((await ended(id)).outcome).toBe("crashed")
    const list = await listThreads(ops, role)
    expect(list.find((t) => t.id === id)!.state).toBe("idle")
  }, 30_000)
})
