import { afterEach, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type NatsConnection } from "@nats-io/transport-node";
import { AckPolicy, DeliverPolicy, jetstream, jetstreamManager } from "@nats-io/jetstream";
import { ensureEventStream, EVENT_STREAM, publishFinished } from "./events";
import { batchesDir, runsDir, writeJsonAtomic } from "./store";

const natsServerBin = Bun.which("nats-server");
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = new Socket();
    sock.once("connect", () => { sock.destroy(); resolve(true); });
    sock.once("error", () => resolve(false));
    sock.connect(port, "127.0.0.1");
  });
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-events-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(): Promise<number> {
  const port = await freePort();
  const proc: ChildProcess = spawn(natsServerBin!, ["-a", "127.0.0.1", "-p", String(port), "-js", "-sd", tempDir()], { stdio: "ignore" });
  cleanups.push(async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    proc.kill("SIGKILL");
    await exited;
  });
  const deadline = Date.now() + 10_000;
  while (!(await portOpen(port))) {
    if (Date.now() > deadline) throw new Error("nats-server did not start");
    await Bun.sleep(50);
  }
  return port;
}

async function connectTo(port: number): Promise<NatsConnection> {
  const nc = await connect({ servers: `nats://127.0.0.1:${port}` });
  cleanups.push(() => nc.close());
  return nc;
}

function writeRun(root: string, batchId: string, runId: string, outcome: string, report?: { status: string; note: string }) {
  const runDir = join(runsDir(root), runId);
  mkdirSync(runDir, { recursive: true });
  writeJsonAtomic(join(runDir, "run.json"), {
    runId, batchId, unit: `cue-run-${runId}.service`, slice: "s", sessionId: "x",
    spec: { agent: "thread", cwd: "/", prompt: "p", ...(report ? { session: "/s.jsonl" } : {}) },
    resolved: {}, acceptedAt: 0,
  });
  if (report) writeJsonAtomic(join(runDir, "report.json"), report);
  writeJsonAtomic(join(runDir, "result.json"), { outcome, report: report ?? null });
}

async function readAll(nc: NatsConnection): Promise<{ subject: string; data: Record<string, unknown> }[]> {
  const jsm = await jetstreamManager(nc);
  const info = await jsm.streams.info(EVENT_STREAM);
  const consumer = await jsm.consumers.add(EVENT_STREAM, { ack_policy: AckPolicy.None, deliver_policy: DeliverPolicy.All });
  const messages = await (await jetstream(nc).consumers.get(EVENT_STREAM, consumer.name)).fetch({ max_messages: 100, expires: 1_000 });
  const out: { subject: string; data: Record<string, unknown> }[] = [];
  for await (const msg of messages) {
    out.push({ subject: msg.subject, data: msg.json() });
    if (out.length === info.state.messages) break;
  }
  return out;
}

test.skipIf(!natsServerBin)("a late subscriber sees each run and batch finished exactly once", async () => {
  const port = await startServer();
  const root = tempDir();
  mkdirSync(batchesDir(root), { recursive: true });
  writeRun(root, "b1", "b1-thread-1", "succeeded", { status: "done", note: "x".repeat(10_000) });
  writeRun(root, "b1", "b1-thread-2", "failed");
  writeJsonAtomic(join(batchesDir(root), "b1.json"), { batchId: "b1", label: "l", runIds: ["b1-thread-1", "b1-thread-2", "b1-thread-3"] });
  mkdirSync(join(runsDir(root), "b1-thread-3"), { recursive: true });
  writeJsonAtomic(join(runsDir(root), "b1-thread-3", "run.json"), { runId: "b1-thread-3", batchId: "b1", spec: { agent: "thread" } });

  const nc = await connectTo(port);
  const js = jetstream(nc);
  await ensureEventStream(nc);
  await ensureEventStream(nc);
  await publishFinished(root, js);
  expect(existsSync(join(batchesDir(root), "b1.published"))).toBe(false);

  writeJsonAtomic(join(runsDir(root), "b1-thread-3", "result.json"), { outcome: "cancelled" });
  await publishFinished(root, js);
  expect(existsSync(join(batchesDir(root), "b1.published"))).toBe(true);

  for (const runId of ["b1-thread-1", "b1-thread-2", "b1-thread-3"]) rmSync(join(runsDir(root), runId, "published.json"));
  rmSync(join(batchesDir(root), "b1.published"));
  await publishFinished(root, js);

  const late = await connectTo(port);
  const events = await readAll(late);
  expect(events.map((e) => e.subject).sort()).toEqual([
    "cue.evt.v1.supervisor.batch.b1.finished",
    "cue.evt.v1.supervisor.run.b1-thread-1.finished",
    "cue.evt.v1.supervisor.run.b1-thread-2.finished",
    "cue.evt.v1.supervisor.run.b1-thread-3.finished",
  ]);
  const run1 = events.find((e) => e.subject.endsWith("b1-thread-1.finished"))!.data;
  expect(run1).toMatchObject({ v: 1, runId: "b1-thread-1", batchId: "b1", label: "l", agent: "thread", outcome: "succeeded" });
  const report = run1.report as { status: string; note: string; truncated: boolean };
  expect(report.status).toBe("done");
  expect(report.truncated).toBe(true);
  expect(report.note.length).toBeLessThanOrEqual(4_096);
  const batch = events.find((e) => e.subject.includes(".batch."))!.data;
  expect(batch).toMatchObject({ v: 1, batchId: "b1", label: "l", counts: { succeeded: 1, failed: 1, cancelled: 1 } });
  expect(batch.runs).toEqual([
    { runId: "b1-thread-1", outcome: "succeeded", reportPath: join(runsDir(root), "b1-thread-1", "report.json") },
    { runId: "b1-thread-2", outcome: "failed", reportPath: null },
    { runId: "b1-thread-3", outcome: "cancelled", reportPath: null },
  ]);
});

test.skipIf(!natsServerBin)("a failed publish leaves no marker", async () => {
  const port = await startServer();
  const root = tempDir();
  writeRun(root, "b2", "b2-thread-1", "succeeded");
  const nc = await connectTo(port);
  await publishFinished(root, jetstream(nc), () => {});
  expect(existsSync(join(runsDir(root), "b2-thread-1", "published.json"))).toBe(false);
});

test.skipIf(!natsServerBin)("a corrupt file does not block other events", async () => {
  const port = await startServer();
  const root = tempDir();
  mkdirSync(batchesDir(root), { recursive: true });
  writeRun(root, "b3", "b3-thread-1", "succeeded");
  mkdirSync(join(runsDir(root), "a-broken"), { recursive: true });
  writeFileSync(join(runsDir(root), "a-broken", "result.json"), "{");
  writeFileSync(join(batchesDir(root), "a.json"), "{");
  writeJsonAtomic(join(batchesDir(root), "b3.json"), { batchId: "b3", runIds: ["b3-thread-1"] });
  const nc = await connectTo(port);
  await ensureEventStream(nc);
  const failures: string[] = [];
  expect(await publishFinished(root, jetstream(nc), (subject) => failures.push(subject))).toBe(2);
  expect(failures.length).toBe(2);
  expect(existsSync(join(runsDir(root), "b3-thread-1", "published.json"))).toBe(true);
  expect(existsSync(join(batchesDir(root), "b3.published"))).toBe(true);
});
