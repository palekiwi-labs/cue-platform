import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CompatSpecError,
  fromCueAgentSpec,
  receiptExitCode,
  toCueAgentRun,
  type TranslatedBatch,
} from "../pi/lib/cue-agent-compat";
import { parseAgentList } from "../pi/lib/delegate-helpers";
import { isTerminal, supervisorRoster, type SupervisorRunState } from "../pi/lib/supervisor-client";
import {
  connectSupervisor,
  fetchRuns,
  submitWithRetry,
  SupervisorError,
  type SupervisorClient,
} from "../pi/lib/supervisor-nats";
import type { CancelTarget } from "./cancel";
import { parseBatchSpec, SpecError, type BatchSpec } from "./spec";
import type { TerminationEvidence } from "./result";
import { batchesDir, readJsonIfExists, runsDir, stateRoot } from "./store";

interface BatchStatus {
  batchId: string;
  label?: string;
  job?: string;
  runs: SupervisorRunState[];
}

const POLL_MS = 2_000;

type WaitOutcome = { interrupted: true } | { interrupted: false; states: SupervisorRunState[] };

async function waitForBatch(
  client: SupervisorClient,
  batchId: string,
  runIds: string[],
  signal: AbortSignal,
): Promise<WaitOutcome> {
  let states = await fetchRuns(client, batchId, runIds);
  while (!states.every(isTerminal)) {
    if (signal.aborted) {
      await client.request("cancel", { kind: "batch", batchId }).catch(() => undefined);
      console.error(`interrupted; cancellation requested for batch ${batchId}`);
      return { interrupted: true };
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    states = await fetchRuns(client, batchId, runIds);
  }
  return { interrupted: false, states };
}

/**
 * Batch status from the daemon. When the reply would exceed the message
 * size limit, the batch tags come from the local batch record and the run
 * states from fetchRuns, so the shape matches the daemon's reply.
 */
export async function batchStatus(client: SupervisorClient, batchId: string, runIds: string[] = []): Promise<BatchStatus> {
  try {
    return await client.request<BatchStatus>("status", { kind: "batch", batchId });
  } catch (error) {
    if (!(error instanceof SupervisorError) || error.code !== "response_too_large") throw error;
  }
  const record = readJsonIfExists<{ label?: string; job?: string }>(join(batchesDir(stateRoot()), `${batchId}.json`));
  return {
    batchId,
    ...(record?.label !== undefined ? { label: record.label } : {}),
    ...(record?.job !== undefined ? { job: record.job } : {}),
    runs: await fetchRuns(client, batchId, runIds),
  };
}

export interface SubmitOptions {
  input: string;
  detach: boolean;
  requestId?: string;
}

function readInput(input: string): string {
  return readFileSync(input === "-" ? 0 : input, "utf8");
}

function isSystemError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";
}

function failureExit(error: SupervisorError): number {
  console.error(`${error.code}: ${error.message}`);
  return ["invalid_request", "conflict", "not_found"].includes(error.code) ? 2 : 3;
}

/**
 * `status|cancel run|batch <id>`: ask the daemon about one run or a whole
 * batch and print its reply. Exit codes: 0 replied, 2 invalid or unknown
 * target, 3 the supervisor was unreachable or failed.
 */
export async function targetCommand(operation: "status" | "cancel", target: CancelTarget): Promise<number> {
  let client: SupervisorClient;
  try {
    client = await connectSupervisor();
  } catch (error) {
    if (error instanceof SupervisorError) return failureExit(error);
    throw error;
  }
  try {
    const reply = operation === "status" && target.kind === "batch"
      ? await batchStatus(client, target.batchId)
      : await client.request(operation, target);
    console.log(JSON.stringify(reply, null, 2));
    return 0;
  } catch (error) {
    if (error instanceof SupervisorError) return failureExit(error);
    throw error;
  } finally {
    await client.close();
  }
}

/**
 * `submit [--detach] [--request-id <id>] [<file>|-]`: submit a batch spec
 * to the daemon. Without --detach, waits and prints the batch status as
 * the receipt. Exit codes: 0 all runs succeeded, 1 a run did not, 2 the
 * spec was rejected, 3 the supervisor was unreachable or failed, 130
 * interrupted (the batch is cancelled first).
 */
export async function submitNative(options: SubmitOptions): Promise<number> {
  let spec: BatchSpec;
  try {
    spec = parseBatchSpec(JSON.parse(readInput(options.input)));
  } catch (error) {
    if (error instanceof SpecError || error instanceof SyntaxError || isSystemError(error)) {
      console.error(`invalid spec: ${error.message}`);
      return 2;
    }
    throw error;
  }
  let client: SupervisorClient;
  try {
    client = await connectSupervisor();
  } catch (error) {
    if (error instanceof SupervisorError) return failureExit(error);
    throw error;
  }
  const interrupted = new AbortController();
  const onSignal = () => interrupted.abort();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const requestId = options.requestId ?? `submit-${randomUUID()}`;
    const accepted = await submitWithRetry(client, requestId, spec);
    if (options.detach) {
      console.log(JSON.stringify(accepted));
      return 0;
    }
    console.error(`batch ${accepted.batchId}: ${accepted.runIds.join(" ")}`);
    const outcome = await waitForBatch(client, accepted.batchId, accepted.runIds, interrupted.signal);
    if (outcome.interrupted) return 130;
    const receipt = await batchStatus(client, accepted.batchId, accepted.runIds);
    console.log(JSON.stringify({ ...receipt, batchId: accepted.batchId }, null, 2));
    if (interrupted.signal.aborted) return 130;
    return outcome.states.every((s) => s.result?.outcome === "succeeded") ? 0 : 1;
  } catch (error) {
    if (error instanceof SupervisorError) return failureExit(error);
    throw error;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await client.close();
  }
}

function cueAgentRoster(): string {
  try {
    return execFileSync("cue-agent", ["agents", "list", "--json"], { encoding: "utf8" });
  } catch (error) {
    throw new CompatSpecError(`cannot read the cue-agent roster: ${(error as Error).message}`);
  }
}

function loadSpec(path: string): TranslatedBatch {
  const roster = supervisorRoster(parseAgentList(cueAgentRoster()));
  return fromCueAgentSpec(JSON.parse(readFileSync(path, "utf8")), roster);
}

function timing(runPath: string) {
  const started = readJsonIfExists<{ startedAt?: number }>(join(runPath, "started.json"));
  const termination = readJsonIfExists<TerminationEvidence>(join(runPath, "outcome.json"));
  return {
    startedAt: typeof started?.startedAt === "number" ? started.startedAt : null,
    finishedAt: typeof termination?.finalizedAt === "number" ? termination.finalizedAt : null,
  };
}

/**
 * `submit --wait --spec <file>`: run a cue-agent batch spec on the
 * supervisor and print a cue-agent-shaped receipt. Exit codes follow
 * cue-agent: 0 all succeeded, 1 a run did not, 2 rejected before launch,
 * 130 interrupted (the batch is cancelled first).
 */
export async function submitCommand(specPath: string): Promise<number> {
  let batch: TranslatedBatch;
  try {
    batch = loadSpec(specPath);
  } catch (error) {
    if (error instanceof CompatSpecError || error instanceof SyntaxError || isSystemError(error)) {
      console.error(`invalid spec: ${error.message}`);
      return 2;
    }
    throw error;
  }

  const client = await connectSupervisor();
  const interrupted = new AbortController();
  const onSignal = () => interrupted.abort();
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const { batchId, runIds } = await submitWithRetry(client, `submit-${randomUUID()}`, { runs: batch.runs });
    console.error(`batch ${batchId}: ${runIds.join(" ")}`);
    const outcome = await waitForBatch(client, batchId, runIds, interrupted.signal);
    if (outcome.interrupted) return 130;
    const root = runsDir(stateRoot());
    const runs = outcome.states.map((state, i) => {
      const runPath = join(root, state.runId);
      return toCueAgentRun(batchId, batch.agents[i], batch.labels[i], state, runPath, timing(runPath));
    });
    console.log(JSON.stringify({ batch_id: batchId, harness: "supervisor", harness_version: null, runs }, null, 2));
    return interrupted.signal.aborted ? 130 : receiptExitCode(runs);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await client.close();
  }
}
