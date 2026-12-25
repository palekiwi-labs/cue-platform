import { existsSync } from "node:fs";
import { reconcile, systemctlIsLive, type UnitIsLive } from "./reconcile";
import { cleanupWorktree, createWorktree, planWorktree, type WorktreeRecord } from "./worktree";
import { join } from "node:path";
import { readReport } from "./finalize";
import { deriveResult, type RunResult } from "./result";
import { systemdRunArgv, sliceName, unitName } from "./launch";
import { loadRoster, resolveBatch, rosterPath, type Resolution } from "./roster";
import type { BatchSpec, RunSpec } from "./spec";
import { batchesDir, ensureDir, newId, readJsonIfExists, runsDir, writeJsonAtomic } from "./store";

export interface RunRecord {
  runId: string;
  batchId: string;
  unit: string;
  slice: string;
  sessionId: string;
  spec: RunSpec;
  resolved: Resolution;
  acceptedAt: number;
  worktree?: WorktreeRecord;
}

export interface LaunchEnvironment {
  root: string;
  piPath: string;
  shPath: string;
  finalizeCommand: (runDir: string) => string[];
  env: NodeJS.ProcessEnv;
  isLive?: UnitIsLive;
}

export class BusyError extends Error {}

function assertSessionsFree(spec: BatchSpec, root: string, isLive: UnitIsLive): void {
  const sessions = spec.runs.flatMap((run) => (run.session !== undefined ? [run.session] : []));
  if (sessions.length === 0) return;
  const duplicate = sessions.find((session, index) => sessions.indexOf(session) !== index);
  if (duplicate !== undefined) throw new BusyError(`session ${duplicate} appears twice in the batch`);
  const states = reconcile(root, isLive);
  for (const [runId, state] of Object.entries(states)) {
    if (state !== "running" && state !== "pending") continue;
    const record = readJsonIfExists<RunRecord>(join(runsDir(root), runId, "run.json"));
    const session = record?.spec.session;
    if (session !== undefined && sessions.includes(session)) {
      throw new BusyError(`session ${session} has a live run ${runId}`);
    }
  }
}

export interface BatchSummary {
  batchId: string;
  label?: string;
  job?: string;
  runs: { runId: string; runDir: string }[];
}

function recordLaunchFailure(runDir: string, message: string): void {
  const result: RunResult = {
    ...deriveResult({ termination: null, cancel: null, events: "" }),
    outcome: "launch_failed",
    error: message,
    report: readReport(runDir),
  };
  writeJsonAtomic(join(runDir, "result.json"), result);
}

/**
 * Resolves a validated batch against the roster, persists its records and
 * launches every run. Throws ResolveError or RosterError before anything is
 * persisted.
 */
export function launchBatch(
  spec: BatchSpec,
  launchEnv: LaunchEnvironment,
  request?: { requestId: string; payload: string },
): BatchSummary {
  const resolutions = resolveBatch(spec, loadRoster(rosterPath(launchEnv.env)));
  assertSessionsFree(spec, launchEnv.root, launchEnv.isLive ?? systemctlIsLive);
  const batchId = newId();
  ensureDir(batchesDir(launchEnv.root));
  const records: RunRecord[] = spec.runs.map((runSpec, index) => {
    const runId = `${batchId}-${runSpec.agent}-${index + 1}`;
    return {
      runId,
      batchId,
      unit: "",
      slice: sliceName(batchId),
      sessionId: runId,
      spec: runSpec,
      resolved: resolutions[index]!,
      acceptedAt: Date.now(),
    };
  });
  for (const record of records) {
    if (record.spec.worktree) {
      record.worktree = planWorktree(record.spec.cwd, record.spec.worktree.base, record.runId);
    }
  }
  for (const record of records) {
    record.unit = unitName(record.runId);
    const runDir = join(runsDir(launchEnv.root), record.runId);
    ensureDir(record.spec.session !== undefined ? runDir : join(runDir, "session"));
    writeJsonAtomic(join(runDir, "run.json"), record);
  }
  const tags = {
    ...(spec.label !== undefined ? { label: spec.label } : {}),
    ...(spec.job !== undefined ? { job: spec.job } : {}),
  };
  writeJsonAtomic(join(batchesDir(launchEnv.root), `${batchId}.json`), {
    batchId,
    ...tags,
    ...request,
    runIds: records.map((record) => record.runId),
    acceptedAt: Date.now(),
  });

  const runs = records.map((record) => {
    const runDir = join(runsDir(launchEnv.root), record.runId);
    try {
      if (record.worktree) createWorktree(record);
    } catch (error) {
      recordLaunchFailure(runDir, error instanceof Error ? error.message : String(error));
      return { runId: record.runId, runDir };
    }
    const argv = systemdRunArgv({
      runId: record.runId,
      batchId,
      ...tags,
      runDir,
      spec: { ...record.spec, cwd: record.worktree?.path ?? record.spec.cwd },
      resolved: record.resolved,
      sessionId: record.sessionId,
      piPath: launchEnv.piPath,
      shPath: launchEnv.shPath,
      finalizeCommand: launchEnv.finalizeCommand(runDir),
      env: launchEnv.env,
    });
    const proc = Bun.spawnSync(argv, { env: launchEnv.env, stdout: "pipe", stderr: "pipe" });
    if (proc.exitCode !== 0) {
      recordLaunchFailure(runDir, `systemd-run exited ${proc.exitCode}: ${proc.stderr.toString().trim()}`);
    }
    return { runId: record.runId, runDir };
  });
  return { batchId, ...tags, runs };
}

/** Polls until every run of the batch has a result.json. */
export async function waitForResults(
  batch: BatchSummary,
  pollMs = 500,
): Promise<{ runId: string; result: RunResult }[]> {
  const pending = new Set(batch.runs.map((run) => run.runDir));
  while (pending.size > 0) {
    for (const runDir of pending) {
      if (!existsSync(join(runDir, "result.json"))) continue;
      const record = readJsonIfExists<RunRecord>(join(runDir, "run.json"))!;
      if (record.worktree && systemctlIsLive(record.unit)) continue;
      cleanupWorktree(runDir, record);
      pending.delete(runDir);
    }
    if (pending.size > 0) await Bun.sleep(pollMs);
  }
  return batch.runs.map((run) => ({
    runId: run.runId,
    result: readJsonIfExists<RunResult>(join(run.runDir, "result.json"))!,
  }));
}
