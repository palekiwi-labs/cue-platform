import { jetstream } from "@nats-io/jetstream"
import { Kvm } from "@nats-io/kv"
import { connect, type NatsConnection } from "@nats-io/transport-node"
import { join } from "node:path"
import type { RunResult } from "./result"
import { batchesDir, readJsonIfExists, runsDir, stateRoot } from "./store"
import type { SupervisorRunState } from "../pi/lib/supervisor-client"
import { API_PREFIX, HEARTBEAT_BUCKET, HEARTBEAT_KEY, HEARTBEAT_TTL_MS } from "./api"

export class SupervisorError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

export interface SupervisorClient {
  request<T>(operation: string, body: unknown, timeoutMs?: number): Promise<T>
  close(): Promise<void>
}

const REQUEST_TIMEOUT_MS = 10_000
const DEFAULT_WAIT_MS = 30_000
const RETRY_DELAY_MS = 500

function waitBudgetMs(env: NodeJS.ProcessEnv): number {
  const raw = env.CUE_SUPERVISOR_WAIT_MS?.trim()
  const value = raw ? Number(raw) : NaN
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_WAIT_MS
}

async function retryUnavailable<T>(budgetMs: number, attempt: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + budgetMs
  for (;;) {
    try {
      return await attempt()
    } catch (error) {
      if (!(error instanceof SupervisorError) || error.code !== "unavailable" || Date.now() >= deadline) throw error
    }
    await Bun.sleep(Math.min(RETRY_DELAY_MS, Math.max(0, deadline - Date.now())))
  }
}

/**
 * Connect once a live supervisor heartbeat is present, retrying for up to
 * CUE_SUPERVISOR_WAIT_MS (default 30s) while NATS or the supervisor is down.
 */
export async function connectSupervisor(env: NodeJS.ProcessEnv = process.env): Promise<SupervisorClient> {
  const budgetMs = waitBudgetMs(env)
  const nc = await retryUnavailable(budgetMs, () => connectOnce(env))
  return {
    request<T>(operation: string, body: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
      return retryUnavailable(budgetMs, () => requestOnce<T>(nc, operation, body, timeoutMs))
    },
    async close() {
      await nc.close()
    },
  }
}

async function connectOnce(env: NodeJS.ProcessEnv): Promise<NatsConnection> {
  let nc: NatsConnection
  try {
    nc = await connect({
      servers: env.CUE_NATS_URL?.trim() || "nats://127.0.0.1:4222",
      name: "cue-delegate",
      timeout: 2_000,
      // Long waits on a run survive a NATS restart; requests stay bounded by their timeout.
      maxReconnectAttempts: -1,
    })
  } catch (error) {
    throw new SupervisorError("unavailable", `cannot reach NATS: ${(error as Error).message}`)
  }
  try {
    const domain = env.CUE_NATS_JS_DOMAIN === undefined ? "pale" : env.CUE_NATS_JS_DOMAIN.trim()
    const kv = await new Kvm(jetstream(nc, domain ? { domain, timeout: 2_000 } : { timeout: 2_000 })).open(HEARTBEAT_BUCKET)
    const entry = await kv.get(HEARTBEAT_KEY)
    const beat = entry && entry.operation === "PUT" ? (entry.json() as { updatedAt?: number }) : null
    if (!beat || typeof beat.updatedAt !== "number" || Date.now() - beat.updatedAt > HEARTBEAT_TTL_MS) {
      throw new SupervisorError("unavailable", "no live supervisor heartbeat")
    }
  } catch (error) {
    await nc.close()
    if (error instanceof SupervisorError) throw error
    throw new SupervisorError("unavailable", `supervisor heartbeat unreadable: ${(error as Error).message}`)
  }
  return nc
}

async function requestOnce<T>(nc: NatsConnection, operation: string, body: unknown, timeoutMs: number): Promise<T> {
  let reply: { ok: boolean; data?: T; error?: { code: string; message: string } }
  try {
    const msg = await nc.request(`${API_PREFIX}.${operation}`, JSON.stringify(body), { timeout: timeoutMs })
    reply = msg.json()
  } catch (error) {
    const text = (error as Error).message ?? String(error)
    const code = /no responders/i.test(text) ? "unavailable" : /timeout/i.test(text) ? "timeout" : "transport"
    throw new SupervisorError(code, `${operation}: ${text}`)
  }
  if (!reply.ok) throw new SupervisorError(reply.error?.code ?? "request_failed", reply.error?.message ?? "request failed")
  return reply.data as T
}

/**
 * Submit with the same request id until acceptance is confirmed. A timeout
 * or transport error leaves acceptance uncertain, so it is retried rather
 * than treated as rejection.
 */
export async function submitWithRetry(
  client: SupervisorClient,
  requestId: string,
  spec: unknown,
  attempts = 3,
): Promise<{ batchId: string; runIds: string[] }> {
  let last: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      return await client.request("submit", { requestId, spec })
    } catch (error) {
      last = error
      if (!(error instanceof SupervisorError) || !["timeout", "transport"].includes(error.code)) throw error
    }
  }
  throw last
}

function localRun(runId: string): SupervisorRunState {
  const result = readJsonIfExists<RunResult>(join(runsDir(stateRoot()), runId, "result.json"))
  return { runId, state: result ? "derived" : "unknown", result }
}

/** Fetch run states, reading run files locally when a reply is too large. */
export async function fetchRuns(
  client: SupervisorClient,
  batchId: string,
  runIds: string[],
): Promise<SupervisorRunState[]> {
  try {
    const data = await client.request<{ runs: SupervisorRunState[] }>("status", { kind: "batch", batchId })
    return data.runs
  } catch (error) {
    if (!(error instanceof SupervisorError) || error.code !== "response_too_large") throw error
  }
  const ids = runIds.length
    ? runIds
    : (readJsonIfExists<{ runIds: string[] }>(join(batchesDir(stateRoot()), `${batchId}.json`))?.runIds ?? [])
  const runs: SupervisorRunState[] = []
  for (const runId of ids) {
    try {
      const data = await client.request<{ runs: SupervisorRunState[] }>("status", { kind: "run", runId })
      runs.push(data.runs[0])
    } catch (error) {
      if (!(error instanceof SupervisorError) || error.code !== "response_too_large") throw error
      runs.push(localRun(runId))
    }
  }
  return runs
}
