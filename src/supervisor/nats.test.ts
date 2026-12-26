import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectSupervisor, SupervisorError, type SupervisorClient } from "./client";
import { serveNats } from "./nats";
import { connect } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import { existsSync, mkdirSync } from "node:fs";
import { EVENT_STREAM } from "./events";
import { runsDir, writeJsonAtomic } from "./store";

const natsServerBin = Bun.which("nats-server");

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
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", () => resolve(false));
    sock.connect(port, "127.0.0.1");
  });
}

async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await Bun.sleep(50);
  }
  throw new Error("condition not met in time");
}

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "supervisor-nats-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(port: number, storeDir: string): Promise<ChildProcess> {
  const proc = spawn(natsServerBin!, ["-a", "127.0.0.1", "-p", String(port), "-js", "-sd", storeDir], { stdio: "ignore" });
  cleanups.push(() => stopServer(proc));
  await waitFor(() => portOpen(port));
  return proc;
}

async function stopServer(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  proc.kill("SIGKILL");
  await exited;
}

function natsEnv(port: number): NodeJS.ProcessEnv {
  return { CUE_NATS_URL: `nats://127.0.0.1:${port}`, CUE_NATS_JS_DOMAIN: "" };
}

function startDaemon(port: number, root: string) {
  const controller = new AbortController();
  const served = serveNats({
    root,
    piPath: "/bin/false",
    shPath: "/bin/sh",
    finalizeCommand: () => ["/bin/true"],
    env: natsEnv(port),
  }, controller.signal);
  const settled = served.then(() => "resolved", (error: Error) => `rejected: ${error.message}`);
  cleanups.push(async () => {
    controller.abort();
    await settled;
  });
  return settled;
}

async function answers(client: SupervisorClient): Promise<boolean> {
  try {
    await client.request("status", { kind: "run", runId: "missing" }, 1_000);
  } catch (error) {
    return error instanceof SupervisorError && error.code === "not_found";
  }
  return false;
}

async function connectWhenReady(env: NodeJS.ProcessEnv): Promise<SupervisorClient> {
  const client = await connectSupervisor(env);
  cleanups.push(() => client.close());
  return client;
}

describe.skipIf(!natsServerBin)("supervisor over nats-server", () => {
  test("the daemon keeps serving after NATS restarts", async () => {
    const port = await freePort();
    const store = tempDir();
    const server = await startServer(port, store);
    const daemon = startDaemon(port, tempDir());
    const client = await connectWhenReady({ ...natsEnv(port), CUE_SUPERVISOR_WAIT_MS: "10000" });
    expect(await answers(client)).toBe(true);

    await stopServer(server);
    await Bun.sleep(300);
    await startServer(port, store);

    const outcome = await Promise.race([daemon, Bun.sleep(500).then(() => "running")]);
    expect(outcome).toBe("running");
    const after = await connectWhenReady({ ...natsEnv(port), CUE_SUPERVISOR_WAIT_MS: "10000" });
    await waitFor(() => answers(after));
  }, 30_000);

  test("the daemon waits for NATS at startup", async () => {
    const port = await freePort();
    const daemon = startDaemon(port, tempDir());
    await Bun.sleep(500);
    expect(await Promise.race([daemon, Bun.sleep(100).then(() => "running")])).toBe("running");
    await startServer(port, tempDir());
    const client = await connectWhenReady({ ...natsEnv(port), CUE_SUPERVISOR_WAIT_MS: "10000" });
    expect(await answers(client)).toBe(true);
  }, 30_000);

  test("stopping the daemon while NATS is down returns promptly", async () => {
    const port = await freePort();
    const controller = new AbortController();
    const served = serveNats({
      root: tempDir(),
      piPath: "/bin/false",
      shPath: "/bin/sh",
      finalizeCommand: () => ["/bin/true"],
      env: natsEnv(port),
    }, controller.signal);
    await Bun.sleep(300);
    controller.abort();
    const outcome = await Promise.race([served.then(() => "returned"), Bun.sleep(2_000).then(() => "hung")]);
    expect(outcome).toBe("returned");
  }, 30_000);

  test("a client waits a bounded time for the supervisor to come up", async () => {
    const port = await freePort();
    await startServer(port, tempDir());
    const pending = connectWhenReady({ ...natsEnv(port), CUE_SUPERVISOR_WAIT_MS: "10000" });
    await Bun.sleep(500);
    startDaemon(port, tempDir());
    expect(await answers(await pending)).toBe(true);
  }, 30_000);

  test("a client gives up as unavailable once the wait is over", async () => {
    const port = await freePort();
    await startServer(port, tempDir());
    const started = Date.now();
    const error = await connectSupervisor({ ...natsEnv(port), CUE_SUPERVISOR_WAIT_MS: "600" }).catch((e) => e);
    expect(error).toBeInstanceOf(SupervisorError);
    expect(error.code).toBe("unavailable");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  test("the daemon publishes finished runs to the event stream", async () => {
    const port = await freePort();
    await startServer(port, tempDir());
    const root = tempDir();
    const runDir = join(runsDir(root), "b-explore-1");
    mkdirSync(runDir, { recursive: true });
    writeJsonAtomic(join(runDir, "run.json"), { runId: "b-explore-1", batchId: "b", spec: { agent: "explore" } });
    writeJsonAtomic(join(runDir, "result.json"), { outcome: "succeeded" });
    startDaemon(port, root);
    await waitFor(() => existsSync(join(runDir, "published.json")));
    const nc = await connect({ servers: `nats://127.0.0.1:${port}` });
    cleanups.push(() => nc.close());
    const info = await (await jetstreamManager(nc)).streams.info(EVENT_STREAM);
    expect(info.state.messages).toBe(1);
  }, 30_000);
});
