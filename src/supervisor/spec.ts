import { isAbsolute, resolve } from "node:path";

export interface RunSpec {
  cwd: string;
  context: string;
  prompt: string;
  agent: string;
  model?: string;
  timeoutSec?: number;
  worktree?: { base: string };
  session?: string;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type Thinking = (typeof THINKING_LEVELS)[number];

export const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface BatchSpec {
  label?: string;
  job?: string;
  runs: RunSpec[];
}

export class SpecError extends Error {}

function fail(path: string, message: string): never {
  throw new SpecError(`${path}: ${message}`);
}

function parseRun(value: unknown, path: string): RunSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object");
  const run = value as Record<string, unknown>;
  const known = new Set(["cwd", "context", "prompt", "model", "timeoutSec", "worktree", "agent", "session"]);
  for (const key of Object.keys(run)) if (!known.has(key)) fail(path, `unknown field ${key}`);
  if (typeof run.cwd !== "string" || !isAbsolute(run.cwd)) fail(`${path}.cwd`, "must be an absolute path");
  if (typeof run.context !== "string" || run.context === "") fail(`${path}.context`, "must be a non-empty string");
  if (typeof run.prompt !== "string" || run.prompt === "") fail(`${path}.prompt`, "must be a non-empty string");
  if (typeof run.agent !== "string" || !NAME_PATTERN.test(run.agent)) {
    fail(`${path}.agent`, "must be an agent name of 1-64 ASCII letters, digits, underscores or hyphens");
  }
  if (run.model !== undefined && (typeof run.model !== "string" || !NAME_PATTERN.test(run.model))) {
    fail(`${path}.model`, "must be a model alias of 1-64 ASCII letters, digits, underscores or hyphens");
  }
  if (
    run.timeoutSec !== undefined &&
    (typeof run.timeoutSec !== "number" || !Number.isInteger(run.timeoutSec) || run.timeoutSec <= 0)
  ) {
    fail(`${path}.timeoutSec`, "must be a positive integer");
  }
  let worktree: RunSpec["worktree"];
  if (run.worktree !== undefined && run.worktree !== false) {
    if (run.worktree === true) worktree = { base: "HEAD" };
    else {
      const value = run.worktree as Record<string, unknown>;
      if (typeof value !== "object" || value === null || Array.isArray(value) ||
          typeof value.base !== "string" || value.base === "" || Object.keys(value).some((key) => key !== "base")) {
        fail(`${path}.worktree`, "must be a boolean or { base: non-empty string }");
      }
      worktree = { base: value.base as string };
    }
  }
  if (run.session !== undefined) {
    if (typeof run.session !== "string" || !isAbsolute(run.session)) fail(`${path}.session`, "must be an absolute path");
    if (worktree !== undefined) fail(`${path}.session`, "cannot be combined with worktree");
  }
  return {
    cwd: run.cwd,
    context: run.context,
    prompt: run.prompt,
    agent: run.agent,
    ...(worktree !== undefined ? { worktree } : {}),
    ...(run.session !== undefined ? { session: resolve(run.session as string) } : {}),
    ...(run.model !== undefined ? { model: run.model as string } : {}),
    ...(run.timeoutSec !== undefined ? { timeoutSec: run.timeoutSec as number } : {}),
  };
}

function tag(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  // Printable ASCII only: the value is passed as a systemd-run --setenv argument.
  if (typeof value !== "string" || !/^[\x20-\x7e]{1,200}$/.test(value)) {
    fail(path, "must be 1-200 printable ASCII characters");
  }
  return value;
}

/** Validates a whole batch spec; throws SpecError on the first problem. */
export function parseBatchSpec(value: unknown): BatchSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("spec", "must be an object");
  const batch = value as Record<string, unknown>;
  for (const key of Object.keys(batch)) if (!["label", "job", "runs"].includes(key)) fail("spec", `unknown field ${key}`);
  const label = tag(batch.label, "spec.label");
  const job = tag(batch.job, "spec.job");
  const runs = batch.runs;
  if (!Array.isArray(runs) || runs.length === 0) fail("spec.runs", "must be a non-empty array");
  return {
    ...(label !== undefined ? { label } : {}),
    ...(job !== undefined ? { job } : {}),
    runs: runs.map((run, index) => parseRun(run, `spec.runs[${index}]`)),
  };
}
