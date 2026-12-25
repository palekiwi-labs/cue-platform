import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isTerminal, type SupervisorRunState } from "../pi/lib/supervisor-client";
import { fetchRuns, submitWithRetry, SupervisorError, type SupervisorClient } from "../supervisor/client";
import { REPORT_STATUSES, type Report } from "../supervisor/result";
import type { RunSpec } from "../supervisor/spec";
import { writeJsonAtomic } from "../supervisor/store";
import { parseTaskAddress, storeRoot } from "./address";
import { listThreads, readThread, resolveThread, saveThread, ThreadError, threadDir, type ThreadRecord } from "./registry";

export interface ThreadDeps {
  env: NodeJS.ProcessEnv;
  connect(): Promise<SupervisorClient>;
  addWorktree(options: { repo: string; branch: string; context: string }): string;
  projectContexts(address: string): string[];
  out(line: string): void;
  err(line: string): void;
  now(): number;
  pollMs?: number;
}

export interface StartOptions {
  task: string;
  repo?: string;
  branch?: string;
  agent?: string;
  model?: string;
  prompt?: string;
  wait: boolean;
}

export interface SendOptions {
  thread: string;
  prompt: string;
  wait: boolean;
}

const REFUSED = ["invalid_request", "conflict", "not_found", "busy"];

function firstPrompt(record: ThreadRecord, extra?: string): string {
  const lines = [
    `Your task is ${record.task}. Read it with \`cue render ${record.task}\` and work on it`,
    `in this worktree (branch ${record.branch}), passing --context ${record.context} on every cue command.`,
  ];
  return extra ? `${lines.join(" ")}\n\n${extra}` : lines.join(" ");
}

function fail(deps: ThreadDeps, error: unknown): number {
  if (error instanceof ThreadError) {
    deps.err(`cue-thread: ${error.message}`);
    return 2;
  }
  if (error instanceof SupervisorError) {
    deps.err(`cue-thread: ${error.code}: ${error.message}`);
    return REFUSED.includes(error.code) ? 2 : 3;
  }
  throw error;
}

async function withClient(deps: ThreadDeps, body: (client: SupervisorClient) => Promise<number>): Promise<number> {
  let client: SupervisorClient;
  try {
    client = await deps.connect();
  } catch (error) {
    return fail(deps, error);
  }
  try {
    return await body(client);
  } catch (error) {
    return fail(deps, error);
  } finally {
    await client.close();
  }
}

async function submitTurn(deps: ThreadDeps, record: ThreadRecord, prompt: string, wait: boolean): Promise<number> {
  return withClient(deps, async (client) => {
    const run: RunSpec = {
      cwd: record.worktree,
      context: record.context,
      agent: record.agent,
      ...(record.model !== undefined ? { model: record.model } : {}),
      session: record.session,
      prompt,
    };
    const accepted = await submitWithRetry(client, `thread-${randomUUID()}`, { label: `thread ${record.task}`, runs: [run] });
    const runId = accepted.runIds[0];
    record.runs.push({ runId, batchId: accepted.batchId, submittedAt: deps.now() });
    saveThread(record, deps.env);
    deps.out(JSON.stringify({ thread: record.task, runId, batchId: accepted.batchId }));
    if (!wait) return 0;
    let states = await fetchRuns(client, accepted.batchId, [runId]);
    while (states.length === 0 || !states.every(isTerminal)) {
      await new Promise((resolve) => setTimeout(resolve, deps.pollMs ?? 2_000));
      states = await fetchRuns(client, accepted.batchId, [runId]);
    }
    const result = states[0]?.result ?? null;
    deps.out(JSON.stringify({
      thread: record.task,
      runId,
      outcome: result?.outcome ?? "unknown",
      text: result?.text ?? null,
      report: result?.report ?? null,
    }, null, 2));
    return 0;
  });
}

/** `start <task>`: create or reuse the thread of a task and submit one turn. */
export async function start(deps: ThreadDeps, options: StartOptions): Promise<number> {
  let record: ThreadRecord;
  let prompt: string;
  try {
    const task = parseTaskAddress(options.task);
    if (!existsSync(join(storeRoot(deps.env), task.address))) {
      throw new ThreadError(`task ${task.address} does not exist in ${storeRoot(deps.env)}`);
    }
    const existing = readThread(task.address, deps.env);
    if (existing !== null) {
      const fixed = (["repo", "branch", "agent", "model"] as const).filter((key) => options[key] !== undefined);
      if (fixed.length > 0) {
        throw new ThreadError(`thread ${existing.task} exists; --${fixed.join(", --")} apply only to a new thread`);
      }
      record = existing;
      prompt = options.prompt ?? "Continue working on the task.";
    } else {
      const repo = options.repo ?? join(deps.env.HOME ?? "", "code", task.org, task.repo);
      const branch = options.branch ?? `feat/${task.slug}`;
      const worktree = deps.addWorktree({ repo, branch, context: task.context });
      record = {
        task: task.address,
        context: task.context,
        repo,
        branch,
        worktree,
        session: join(threadDir(task.address, deps.env), "session.jsonl"),
        agent: options.agent ?? "thread",
        ...(options.model !== undefined ? { model: options.model } : {}),
        createdAt: deps.now(),
        runs: [],
      };
      saveThread(record, deps.env);
      prompt = firstPrompt(record, options.prompt);
    }
  } catch (error) {
    return fail(deps, error);
  }
  return submitTurn(deps, record, prompt, options.wait);
}

/** `send <thread> <prompt>`: submit one resume turn on the thread's session. */
export async function send(deps: ThreadDeps, options: SendOptions): Promise<number> {
  let record: ThreadRecord;
  try {
    record = resolveThread(options.thread, deps.env);
  } catch (error) {
    return fail(deps, error);
  }
  return submitTurn(deps, record, options.prompt, options.wait);
}

/** `status [<thread>] [--project <context>]`: last run state and report per thread. */
export async function status(deps: ThreadDeps, options: { thread?: string; project?: string }): Promise<number> {
  let threads: ThreadRecord[];
  try {
    if (options.thread !== undefined) threads = [resolveThread(options.thread, deps.env)];
    else threads = listThreads(deps.env);
    if (options.project !== undefined) {
      const prefixes = deps.projectContexts(options.project).map((c) => `${c}/`);
      threads = threads.filter((t) => prefixes.some((p) => t.task.startsWith(p)));
    }
  } catch (error) {
    return fail(deps, error);
  }
  return withClient(deps, async (client) => {
    const rows = [];
    for (const thread of threads) {
      const last = thread.runs[thread.runs.length - 1];
      let state: SupervisorRunState | null = null;
      if (last) {
        try {
          const reply = await client.request<{ runs: SupervisorRunState[] }>("status", { kind: "run", runId: last.runId });
          state = reply.runs[0] ?? null;
        } catch (error) {
          if (!(error instanceof SupervisorError) || error.code !== "not_found") throw error;
        }
      }
      rows.push({
        thread: thread.task,
        lastRunId: last?.runId ?? null,
        state: state?.state ?? (last ? "unknown" : null),
        outcome: state?.result?.outcome ?? null,
        report: state?.result?.report ?? null,
      });
    }
    deps.out(JSON.stringify(rows, null, 2));
    return 0;
  });
}

/** `report done|blocked|waiting --note <text>`: write the turn's report for the supervisor. */
export function report(deps: ThreadDeps, args: string[]): number {
  const [statusArg, flag, note, ...rest] = args;
  if (!REPORT_STATUSES.includes(statusArg as Report["status"]) || flag !== "--note" || !note?.trim() || rest.length) {
    deps.err(`usage: cue-thread report ${REPORT_STATUSES.join("|")} --note <text>`);
    return 2;
  }
  const path = deps.env.CUE_REPORT_PATH;
  const missing = ["CUE_REPORT_PATH", "CUE_RUN_ID"].filter((name) => !deps.env[name]);
  if (missing.length || !path) {
    deps.err(`cue-thread: ${missing.join(" and ")} unset; report only works inside a supervisor run`);
    return 2;
  }
  const value: Report = { status: statusArg as Report["status"], note };
  writeJsonAtomic(path, value);
  return 0;
}
