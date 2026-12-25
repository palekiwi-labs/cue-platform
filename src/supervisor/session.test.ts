import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiReply, handleRequest } from "./api";
import { finalize } from "./finalize";
import { piArgv, systemdRunArgv } from "./launch";
import { reconcile } from "./reconcile";
import type { Resolution } from "./roster";
import type { LaunchEnvironment } from "./run";
import { parseBatchSpec } from "./spec";
import { writeJsonAtomic } from "./store";
import { writeRoster } from "./test-roster";

const resolved: Resolution = {
  agent: { name: "thread" },
  model: { alias: "flash", id: "google/gemini-3.8-flash" },
  timeoutSec: 900,
};
const run = { cwd: "/tmp", context: "ctx", prompt: "hi", agent: "thread", session: "/threads/t1.jsonl" };

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sup-session-"));
  roots.push(dir);
  return dir;
}

describe("session spec", () => {
  test("accepts an absolute session file", () => {
    expect(parseBatchSpec({ runs: [run] }).runs[0]).toEqual(run);
  });

  test("normalizes the session path", () => {
    expect(parseBatchSpec({ runs: [{ ...run, session: "/threads/./x/../t1.jsonl" }] }).runs[0]!.session)
      .toBe("/threads/t1.jsonl");
  });

  test("rejects a relative session and session with worktree", () => {
    expect(() => parseBatchSpec({ runs: [{ ...run, session: "t1.jsonl" }] })).toThrow("session");
    expect(() => parseBatchSpec({ runs: [{ ...run, worktree: true }] })).toThrow("session");
  });
});

describe("session argv", () => {
  test("pi resumes the session file instead of a per-run session dir", () => {
    const argv = piArgv({ piPath: "/bin/pi", runDir: "/r", sessionId: "sid", spec: run, resolved });
    expect(argv).toEqual(["/bin/pi", "-p", "--mode", "json", "--model", "google/gemini-3.8-flash",
      "--session", "/threads/t1.jsonl", "hi"]);
  });

  test("runs without a session get no report path", () => {
    const { session: _, ...plain } = run;
    const argv = systemdRunArgv({
      runId: "r1", batchId: "b1", runDir: "/state/runs/r1", spec: plain, resolved, sessionId: "sid",
      piPath: "/bin/pi", shPath: "/bin/sh", finalizeCommand: ["/bin/true"], env: {},
    });
    expect(argv).toContain("--setenv=CUE_RUN_ID=r1");
    expect(argv.some((arg) => arg.startsWith("--setenv=CUE_REPORT_PATH"))).toBe(false);
  });

  test("session units get their run id and report path", () => {
    const argv = systemdRunArgv({
      runId: "r1", batchId: "b1", runDir: "/state/runs/r1", spec: run, resolved, sessionId: "sid",
      piPath: "/bin/pi", shPath: "/bin/sh", finalizeCommand: ["/bin/true"], env: {},
    });
    expect(argv).toContain("--setenv=CUE_RUN_ID=r1");
    expect(argv).toContain("--setenv=CUE_REPORT_PATH=/state/runs/r1/report.json");
  });
});

describe("session report", () => {
  const ok = { SERVICE_RESULT: "success", EXIT_CODE: "exited", EXIT_STATUS: "0" };
  function sessionRunDir(session?: string): string {
    const dir = tempDir();
    writeFileSync(join(dir, "run.json"), JSON.stringify({ spec: { ...run, session } }));
    return dir;
  }
  const result = (dir: string) => JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));

  test("finalize reads the report into the result", () => {
    const dir = sessionRunDir(run.session);
    writeFileSync(join(dir, "report.json"), JSON.stringify({ status: "waiting", note: "need input" }));
    finalize(dir, ok, 1);
    expect(result(dir).report).toEqual({ status: "waiting", note: "need input" });
  });

  test("a missing or invalid report becomes blocked", () => {
    const missing = sessionRunDir(run.session);
    finalize(missing, ok, 1);
    expect(result(missing).report).toEqual({ status: "blocked", note: "no report" });
    const invalid = sessionRunDir(run.session);
    writeFileSync(join(invalid, "report.json"), JSON.stringify({ status: "great" }));
    finalize(invalid, ok, 1);
    expect(result(invalid).report).toEqual({ status: "blocked", note: "invalid report" });
  });

  test("runs without a session carry no report", () => {
    const dir = sessionRunDir();
    finalize(dir, ok, 1);
    expect(result(dir).report).toBeNull();
  });

  test("reconcile of a lost session run synthesizes the report", () => {
    const root = tempDir();
    const dir = join(root, "runs", "lost");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), JSON.stringify({ unit: "u", acceptedAt: 0, spec: run }));
    writeFileSync(join(dir, "started.json"), "{}");
    reconcile(root, () => false, 10_000, 1_000);
    expect(result(dir).report).toEqual({ status: "blocked", note: "no report" });
  });
});

describe("session busy", () => {
  function environment(isLive: (unit: string) => boolean): LaunchEnvironment {
    return {
      root: tempDir(), piPath: "/bin/true", shPath: "/bin/sh", finalizeCommand: () => ["/bin/true"],
      env: { CUE_SUPERVISOR_ROSTER: writeRoster() }, isLive,
    };
  }
  const submit = (requestId: string, runs: unknown[]) => ({ requestId, spec: { runs } });
  const sessionRun = { ...run, agent: "test" };

  test("a second submit on a live session is refused until the first finishes", () => {
    let live = true;
    const env = environment(() => live);
    const spawn = spyOn(Bun, "spawnSync").mockImplementation((() =>
      ({ exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) })) as any);
    try {
      const first = handleRequest("submit", submit("a", [sessionRun]), env) as { runIds: string[] };
      expect(apiReply("submit", submit("b", [sessionRun]), env))
        .toMatchObject({ ok: false, error: { code: "busy" } });
      expect(apiReply("submit", submit("c", [{ ...sessionRun, session: "/threads/other.jsonl" }]), env))
        .toMatchObject({ ok: true });
      live = false;
      writeJsonAtomic(join(env.root, "runs", first.runIds[0]!, "result.json"), { outcome: "succeeded" });
      expect(apiReply("submit", submit("d", [sessionRun]), env)).toMatchObject({ ok: true });
    } finally { spawn.mockRestore(); }
  });

  test("a session run that fails to launch reports blocked", () => {
    const env = environment(() => false);
    const spawn = spyOn(Bun, "spawnSync").mockImplementation((() =>
      ({ exitCode: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("boom") })) as any);
    try {
      const { runIds } = handleRequest("submit", submit("a", [sessionRun]), env) as { runIds: string[] };
      expect(JSON.parse(readFileSync(join(env.root, "runs", runIds[0]!, "result.json"), "utf8")).report)
        .toEqual({ status: "blocked", note: "no report" });
    } finally { spawn.mockRestore(); }
  });

  test("one batch cannot hold two runs on one session", () => {
    const env = environment(() => false);
    expect(apiReply("submit", submit("a", [sessionRun, sessionRun]), env))
      .toMatchObject({ ok: false, error: { code: "busy" } });
  });
});
