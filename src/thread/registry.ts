import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ensureDir, readJsonIfExists, writeJsonAtomic } from "../supervisor/store";

export class ThreadError extends Error {}

export interface ThreadRun {
  runId: string;
  batchId: string;
  submittedAt: number;
}

export interface ThreadRecord {
  task: string;
  context: string;
  repo: string;
  branch: string;
  worktree: string;
  session: string;
  agent: string;
  model?: string;
  createdAt: number;
  runs: ThreadRun[];
}

export function threadStateRoot(env: NodeJS.ProcessEnv): string {
  return env.CUE_THREAD_STATE?.trim() || join(env.HOME ?? homedir(), ".local", "state", "cue-thread");
}

/** Directory name of a thread: the task address without `.md`, `/` replaced by `+`. */
export function threadDirName(task: string): string {
  return task.replace(/\.md$/, "").replaceAll("/", "+");
}

export function threadDir(task: string, env: NodeJS.ProcessEnv): string {
  return join(threadStateRoot(env), threadDirName(task));
}

export function readThread(task: string, env: NodeJS.ProcessEnv): ThreadRecord | null {
  return readJsonIfExists<ThreadRecord>(join(threadDir(task, env), "thread.json"));
}

export function saveThread(record: ThreadRecord, env: NodeJS.ProcessEnv): void {
  const dir = threadDir(record.task, env);
  ensureDir(dir);
  writeJsonAtomic(join(dir, "thread.json"), record);
}

export function listThreads(env: NodeJS.ProcessEnv): ThreadRecord[] {
  const root = threadStateRoot(env);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .map((name) => readJsonIfExists<ThreadRecord>(join(root, name, "thread.json")))
    .filter((record): record is ThreadRecord => record !== null);
}

/** Resolves a task address or a task slug alias to its thread record. */
export function resolveThread(ref: string, env: NodeJS.ProcessEnv): ThreadRecord {
  if (ref.includes("/")) {
    const record = readThread(ref, env);
    if (record === null) throw new ThreadError(`no thread for ${ref}`);
    return record;
  }
  const matches = listThreads(env).filter((t) => t.task.split("/").pop() === `${ref}.md`);
  if (matches.length === 0) throw new ThreadError(`no thread for ${ref}`);
  if (matches.length > 1) {
    throw new ThreadError(`ambiguous thread ${ref}; use the task address:\n${matches.map((t) => `  ${t.task}`).join("\n")}`);
  }
  return matches[0];
}
