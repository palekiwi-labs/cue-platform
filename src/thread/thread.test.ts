import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SupervisorError, type SupervisorClient } from "../supervisor/client";
import { parseTaskAddress } from "./address";
import { report, send, start, status, type ThreadDeps } from "./commands";
import { listThreads, resolveThread, ThreadError, threadDirName } from "./registry";

const TASK = "acme/webapp/auth/task/fix-login.md";

interface Harness {
  deps: ThreadDeps;
  submits: { requestId: string; spec: any }[];
  worktrees: { repo: string; branch: string; context: string }[];
  out: string[];
  err: string[];
  state: string;
  store: string;
}

function harness(options: { submit?: (body: any) => unknown; status?: (body: any) => unknown } = {}): Harness {
  const root = mkdtempSync(join(tmpdir(), "cue-thread-"));
  const store = join(root, "store");
  const state = join(root, "state");
  mkdirSync(join(store, "acme/webapp/auth/task"), { recursive: true });
  writeFileSync(join(store, TASK), "---\ntitle: t\n---\n");
  const h: Harness = { submits: [], worktrees: [], out: [], err: [], state, store } as unknown as Harness;
  let n = 0;
  const client: SupervisorClient = {
    async request<T>(operation: string, body: any) {
      if (operation === "submit") {
        h.submits.push(body);
        if (options.submit) return options.submit(body) as T;
        n++;
        return { batchId: `b${n}`, runIds: [`r${n}`] } as T;
      }
      if (operation === "status" && options.status) return options.status(body) as T;
      throw new SupervisorError("not_found", "no");
    },
    async close() {},
  };
  h.deps = {
    env: { CUE_STORE: store, CUE_THREAD_STATE: state, HOME: join(root, "home") },
    connect: async () => client,
    addWorktree: (o) => {
      h.worktrees.push(o);
      return `/wt/${o.branch}`;
    },
    out: (s) => h.out.push(s),
    err: (s) => h.err.push(s),
    now: () => 1000,
    projectContexts: (address) => [address],
    pollMs: 1,
  };
  return h;
}

describe("parseTaskAddress", () => {
  test("splits a valid address", () => {
    expect(parseTaskAddress(TASK)).toEqual({
      address: TASK,
      org: "acme",
      repo: "webapp",
      context: "acme/webapp/auth",
      slug: "fix-login",
    });
  });

  test("rejects other shapes", () => {
    for (const bad of ["acme/webapp/auth/plan/x.md", "acme/webapp/task/x.md", "acme/webapp/auth/task/x", "a/../c/task/x.md"]) {
      expect(() => parseTaskAddress(bad)).toThrow(ThreadError);
    }
  });
});

describe("start", () => {
  test("creates the record and submits a session run", async () => {
    const h = harness();
    expect(await start(h.deps, { task: TASK, wait: false })).toBe(0);
    expect(h.worktrees).toEqual([{ repo: join(h.deps.env.HOME!, "code/acme/webapp"), branch: "feat/fix-login", context: "acme/webapp/auth" }]);
    const dir = join(h.state, threadDirName(TASK));
    const record = JSON.parse(readFileSync(join(dir, "thread.json"), "utf8"));
    expect(record.task).toBe(TASK);
    expect(record.session).toBe(join(dir, "session.jsonl"));
    expect(record.runs).toEqual([{ runId: "r1", batchId: "b1", submittedAt: 1000 }]);
    expect(h.submits).toHaveLength(1);
    const run = h.submits[0].spec.runs[0];
    expect(run).toMatchObject({ cwd: "/wt/feat/fix-login", context: "acme/webapp/auth", agent: "thread", session: join(dir, "session.jsonl") });
    expect(run.prompt).toContain(TASK);
    expect(run.model).toBeUndefined();
    expect(JSON.parse(h.out[0])).toEqual({ thread: TASK, runId: "r1", batchId: "b1" });
  });

  test("honours options and appends the prompt", async () => {
    const h = harness();
    await start(h.deps, { task: TASK, repo: "/r", branch: "x/y", agent: "other", model: "fast", prompt: "focus on tests", wait: false });
    expect(h.worktrees[0]).toEqual({ repo: "/r", branch: "x/y", context: "acme/webapp/auth" });
    const run = h.submits[0].spec.runs[0];
    expect(run).toMatchObject({ agent: "other", model: "fast" });
    expect(run.prompt).toContain("focus on tests");
  });

  test("fails for a missing task", async () => {
    const h = harness();
    expect(await start(h.deps, { task: "acme/webapp/auth/task/nope.md", wait: false })).toBe(2);
    expect(h.submits).toHaveLength(0);
  });

  test("reuses an existing thread and submits a resume", async () => {
    const h = harness();
    await start(h.deps, { task: TASK, wait: false });
    expect(await start(h.deps, { task: TASK, prompt: "go on", wait: false })).toBe(0);
    expect(h.worktrees).toHaveLength(1);
    expect(listThreads(h.deps.env)).toHaveLength(1);
    expect(h.submits[1].spec.runs[0].prompt).toBe("go on");
    expect(h.submits[1].spec.runs[0].session).toBe(h.submits[0].spec.runs[0].session);
    expect(listThreads(h.deps.env)[0].runs.map((r) => r.runId)).toEqual(["r1", "r2"]);
  });

  test("refuses thread options when the thread already exists", async () => {
    const h = harness();
    await start(h.deps, { task: TASK, wait: false });
    expect(await start(h.deps, { task: TASK, branch: "other", wait: false })).toBe(2);
    expect(h.submits).toHaveLength(1);
  });

  test("--wait keeps polling while the supervisor returns no run state", async () => {
    let polls = 0;
    const result = { outcome: "succeeded", text: "hi", report: { status: "done", note: "ok" } };
    const h = harness({
      status: () => (polls++ < 2 ? { runs: [] } : { runs: [{ runId: "r1", state: "finished", result }] }),
    });
    expect(await start(h.deps, { task: TASK, wait: true })).toBe(0);
    expect(JSON.parse(h.out[h.out.length - 1])).toMatchObject({ outcome: "succeeded" });
  });

  test("supervisor unreachable exits 3", async () => {
    const h = harness();
    h.deps.connect = async () => {
      throw new SupervisorError("unavailable", "down");
    };
    expect(await start(h.deps, { task: TASK, wait: false })).toBe(3);
  });
});

describe("send", () => {
  test("submits a resume on the thread session by slug", async () => {
    const h = harness();
    await start(h.deps, { task: TASK, wait: false });
    expect(await send(h.deps, { thread: "fix-login", prompt: "next", wait: false })).toBe(0);
    expect(h.submits[1].spec.runs[0]).toMatchObject({ prompt: "next", cwd: "/wt/feat/fix-login" });
  });

  test("busy maps to exit 2", async () => {
    const h = harness();
    await start(h.deps, { task: TASK, wait: false });
    h.deps.connect = async () => ({
      async request<T>(): Promise<T> {
        throw new SupervisorError("busy", "session has a live run");
      },
      async close() {},
    });
    expect(await send(h.deps, { thread: TASK, prompt: "next", wait: false })).toBe(2);
    expect(h.err.join("\n")).toContain("session has a live run");
  });

  test("unknown thread exits 2", async () => {
    const h = harness();
    expect(await send(h.deps, { thread: "nope", prompt: "x", wait: false })).toBe(2);
  });

  test("--wait prints the outcome and report", async () => {
    let polls = 0;
    const result = { outcome: "succeeded", text: "hi", report: { status: "done", note: "ok" } };
    const h = harness({
      status: () => ({ runs: [{ runId: "r1", state: polls++ ? "finished" : "running", result: polls > 1 ? result : null }] }),
    });
    expect(await start(h.deps, { task: TASK, wait: true })).toBe(0);
    expect(JSON.parse(h.out[h.out.length - 1])).toMatchObject({ runId: "r1", outcome: "succeeded", text: "hi", report: { status: "done", note: "ok" } });
  });
});

describe("resolveThread", () => {
  test("ambiguous slug lists matches", async () => {
    const h = harness();
    const other = "acme/other/ctx/task/fix-login.md";
    mkdirSync(join(h.store, "acme/other/ctx/task"), { recursive: true });
    writeFileSync(join(h.store, other), "");
    await start(h.deps, { task: TASK, wait: false });
    await start(h.deps, { task: other, wait: false });
    expect(() => resolveThread("fix-login", h.deps.env)).toThrow(/ambiguous.*acme\/other\/ctx\/task\/fix-login\.md/s);
    expect(resolveThread(other, h.deps.env).task).toBe(other);
  });
});

describe("status", () => {
  test("reports last run state and filters by project prefix", async () => {
    const h = harness({
      status: () => ({ runs: [{ runId: "r1", state: "finished", result: { outcome: "failed", report: { status: "blocked", note: "no report" } } }] }),
    });
    await start(h.deps, { task: TASK, wait: false });
    expect(await status(h.deps, { project: "acme/webapp/auth" })).toBe(0);
    expect(JSON.parse(h.out[h.out.length - 1])).toEqual([
      { thread: TASK, lastRunId: "r1", state: "finished", outcome: "failed", report: { status: "blocked", note: "no report" } },
    ]);
    expect(await status(h.deps, { project: "acme/webapp/au" })).toBe(0);
    expect(JSON.parse(h.out[h.out.length - 1])).toEqual([]);
  });
});

describe("report", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cue-report-"));
  });

  test("writes the report file", () => {
    const path = join(dir, "report.json");
    const h = harness();
    h.deps.env = { CUE_REPORT_PATH: path, CUE_RUN_ID: "r1" };
    expect(report(h.deps, ["waiting", "--note", "which db?"])).toBe(0);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ status: "waiting", note: "which db?" });
  });

  test("rejects bad status or missing note", () => {
    const h = harness();
    h.deps.env = { CUE_REPORT_PATH: join(dir, "r.json"), CUE_RUN_ID: "r1" };
    expect(report(h.deps, ["finished", "--note", "x"])).toBe(2);
    expect(report(h.deps, ["done"])).toBe(2);
    expect(report(h.deps, ["done", "--note", ""])).toBe(2);
    expect(existsSync(join(dir, "r.json"))).toBe(false);
  });

  test("fails without the run environment", () => {
    const h = harness();
    h.deps.env = { CUE_RUN_ID: "r1" };
    expect(report(h.deps, ["done", "--note", "x"])).toBe(2);
    h.deps.env = { CUE_REPORT_PATH: join(dir, "r.json") };
    expect(report(h.deps, ["done", "--note", "x"])).toBe(2);
    expect(h.err.join("\n")).toContain("CUE_RUN_ID");
  });
});
