import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { nanos, type NatsConnection } from "@nats-io/transport-node";
import { JetStreamApiCodes, JetStreamApiError, jetstreamManager, StorageType, type JetStreamClient, type StreamConfig } from "@nats-io/jetstream";
import { REPORT_FILE } from "./launch";
import type { RunOutcomeKind, RunResult } from "./result";
import type { RunRecord } from "./run";
import { batchesDir, readJsonIfExists, runsDir, writeJsonAtomic } from "./store";

export const EVENT_STREAM = "CUE_EVT_SUPERVISOR";
export const EVENT_PREFIX = "cue.evt.v1.supervisor";
const NOTE_LIMIT = 4_096;
const RUN_MARKER = "published.json";

interface BatchRecord {
  batchId: string;
  label?: string;
  job?: string;
  runIds: string[];
}

export type PublishFailure = (target: string, error: Error) => void;

const logFailure: PublishFailure = (target, error) => {
  console.error(JSON.stringify({ publish: "failed", target, error: error.message }));
};

export async function ensureEventStream(nc: NatsConnection, domain?: string): Promise<void> {
  const jsm = await jetstreamManager(nc, domain ? { domain } : {});
  const config: Partial<StreamConfig> & { name: string } = {
    name: EVENT_STREAM,
    subjects: [`${EVENT_PREFIX}.>`],
    storage: StorageType.File,
    max_age: nanos(7 * 24 * 60 * 60 * 1_000),
    duplicate_window: nanos(2 * 60 * 1_000),
  };
  try {
    await jsm.streams.info(EVENT_STREAM);
  } catch (error) {
    if (!(error instanceof JetStreamApiError) || error.code !== JetStreamApiCodes.StreamNotFound) throw error;
    await jsm.streams.add(config);
    return;
  }
  await jsm.streams.update(EVENT_STREAM, config);
}

function tags(record: { label?: string; job?: string }) {
  return {
    ...(record.label !== undefined ? { label: record.label } : {}),
    ...(record.job !== undefined ? { job: record.job } : {}),
  };
}

function sessionReportPath(runDir: string, record: RunRecord | null): string | null {
  return record?.spec?.session !== undefined ? join(runDir, REPORT_FILE) : null;
}

async function publishOnce(
  js: JetStreamClient,
  subject: string,
  msgID: string,
  payload: unknown,
  marker: string,
  onFailure: PublishFailure,
): Promise<boolean> {
  try {
    await js.publish(subject, JSON.stringify(payload), { msgID, timeout: 2_000 });
  } catch (error) {
    onFailure(subject, error as Error);
    return false;
  }
  // Written only after the ack: a crash in between republishes, and consumers dedupe by id.
  writeJsonAtomic(marker, { publishedAt: Date.now() });
  return true;
}

function readSafely<T>(path: string, onFailure: PublishFailure): T | null {
  try {
    return readJsonIfExists<T>(path);
  } catch (error) {
    onFailure(path, error as Error);
    return null;
  }
}

/**
 * Publishes run.finished for every run with a result and batch.finished for
 * every batch whose runs all have one, skipping those already marked.
 * Returns the number of failed publishes; unreadable files are only reported.
 */
export async function publishFinished(root: string, js: JetStreamClient, onFailure: PublishFailure = logFailure): Promise<number> {
  let failures = 0;
  const failPublish: PublishFailure = (subject, error) => { failures++; onFailure(subject, error); };
  const runs = runsDir(root);
  const batches = batchesDir(root);
  const batchRecords = new Map<string, BatchRecord>();
  for (const file of existsSync(batches) ? readdirSync(batches) : []) {
    if (!file.endsWith(".json")) continue;
    const batch = readSafely<BatchRecord>(join(batches, file), onFailure);
    if (batch !== null && Array.isArray(batch.runIds)) batchRecords.set(batch.batchId, batch);
  }
  const outcomes = new Map<string, RunOutcomeKind>();
  for (const runId of existsSync(runs) ? readdirSync(runs) : []) {
    const runDir = join(runs, runId);
    const result = readSafely<RunResult>(join(runDir, "result.json"), onFailure);
    if (result === null) continue;
    // Batches need the outcomes of runs that were already published.
    outcomes.set(runId, result.outcome);
    if (existsSync(join(runDir, RUN_MARKER))) continue;
    const record = readSafely<RunRecord>(join(runDir, "run.json"), onFailure);
    const note = result.report?.note ?? "";
    await publishOnce(js, `${EVENT_PREFIX}.run.${runId}.finished`, runId, {
      v: 1,
      runId,
      batchId: record?.batchId ?? null,
      ...tags(batchRecords.get(record?.batchId ?? "") ?? {}),
      agent: record?.spec?.agent ?? null,
      outcome: result.outcome,
      report: result.report
        ? { status: result.report.status, note: note.slice(0, NOTE_LIMIT), truncated: note.length > NOTE_LIMIT }
        : null,
      reportPath: sessionReportPath(runDir, record),
    }, join(runDir, RUN_MARKER), failPublish);
  }

  for (const [batchId, batch] of batchRecords) {
    const marker = join(batches, `${batchId}.published`);
    if (existsSync(marker)) continue;
    if (!batch.runIds.every((runId) => outcomes.has(runId))) continue;
    const counts: Partial<Record<RunOutcomeKind, number>> = {};
    for (const runId of batch.runIds) {
      const outcome = outcomes.get(runId)!;
      counts[outcome] = (counts[outcome] ?? 0) + 1;
    }
    await publishOnce(js, `${EVENT_PREFIX}.batch.${batchId}.finished`, batchId, {
      v: 1,
      batchId,
      ...tags(batch),
      counts,
      runs: batch.runIds.map((runId) => {
        const runDir = join(runs, runId);
        return { runId, outcome: outcomes.get(runId)!, reportPath: sessionReportPath(runDir, readSafely<RunRecord>(join(runDir, "run.json"), onFailure)) };
      }),
    }, marker, failPublish);
  }
  return failures;
}
