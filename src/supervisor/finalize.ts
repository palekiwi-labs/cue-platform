import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_FILE } from "./launch";
import {
  deriveResult,
  REPORT_STATUSES,
  type CancelIntent,
  type Report,
  type RunResult,
  type TerminationEvidence,
} from "./result";
import type { RunRecord } from "./run";
import { readJsonIfExists, writeJsonAtomic } from "./store";

/** Reads the termination evidence systemd passes to ExecStopPost. */
export function terminationFromEnv(env: NodeJS.ProcessEnv, now: number): TerminationEvidence {
  return {
    serviceResult: env.SERVICE_RESULT ?? "",
    exitCode: env.EXIT_CODE ?? "",
    exitStatus: env.EXIT_STATUS ?? "",
    finalizedAt: now,
  };
}

/** The report of a session run, synthesized as blocked when missing or invalid; null for other runs. */
export function readReport(runDir: string): Report | null {
  const record = readJsonIfExists<Partial<RunRecord>>(join(runDir, "run.json"));
  if (record?.spec?.session === undefined) return null;
  let report: unknown;
  try {
    report = readJsonIfExists<unknown>(join(runDir, REPORT_FILE));
  } catch {
    return { status: "blocked", note: "invalid report" };
  }
  if (report === null) return { status: "blocked", note: "no report" };
  // thread_report writes summary; note is the field of the older report command.
  const { status, note: legacyNote, summary } = report as Record<string, unknown>;
  const note = legacyNote ?? summary;
  if (!REPORT_STATUSES.includes(status as Report["status"]) || (note !== undefined && typeof note !== "string")) {
    return { status: "blocked", note: "invalid report" };
  }
  return { status: status as Report["status"], note: (note as string | undefined) ?? "" };
}

/** Derives result.json from the files of a run directory. Idempotent. */
export function deriveRunDir(runDir: string): RunResult {
  const termination = readJsonIfExists<TerminationEvidence>(join(runDir, "outcome.json"));
  const cancel = readJsonIfExists<CancelIntent>(join(runDir, "cancel"));
  const eventsPath = join(runDir, "events.jsonl");
  const events = existsSync(eventsPath) ? readFileSync(eventsPath, "utf8") : "";
  const result = deriveResult({ termination, cancel, events, report: readReport(runDir) });
  writeJsonAtomic(join(runDir, "result.json"), result);
  return result;
}

/** ExecStopPost entry point: records the outcome, then derives the result. */
export function finalize(runDir: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): void {
  const outcomePath = join(runDir, "outcome.json");
  if (!existsSync(outcomePath)) writeJsonAtomic(outcomePath, terminationFromEnv(env, now));
  deriveRunDir(runDir);
}
