import { spawn } from "node:child_process"
import type { BatchSpec } from "../../supervisor/spec"
import type { SupervisorRunState } from "./supervisor-client"

export const SUPERVISOR_BINARY = "cue-supervisor"

const KILL_GRACE_MS = 10_000

export interface BatchStatusReply {
  batchId: string
  label?: string
  job?: string
  runs: SupervisorRunState[]
}

export interface Accepted {
  batchId: string
  runIds: string[]
}

export interface CliResult {
  code: number | null
  stdout: string
  stderr: string
}

export class SupervisorCliError extends Error {
  constructor(
    public exitCode: number | null,
    message: string,
  ) {
    super(message)
  }
}

/** Run one cue-supervisor command; abort sends SIGINT, then SIGKILL after a grace period. */
export function runCli(args: string[], options: { stdin?: string; cwd?: string; signal?: AbortSignal } = {}): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(SUPERVISOR_BINARY, args, { cwd: options.cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let killTimer: ReturnType<typeof setTimeout> | undefined
    child.stdout.on("data", (d) => (stdout += d))
    child.stderr.on("data", (d) => (stderr += d))
    const onAbort = () => {
      child.kill("SIGINT")
      killTimer = setTimeout(() => child.kill("SIGKILL"), KILL_GRACE_MS)
    }
    options.signal?.addEventListener("abort", onAbort, { once: true })
    child.on("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort)
      clearTimeout(killTimer)
      reject(new SupervisorCliError(null, `${SUPERVISOR_BINARY}: ${error.message}`))
    })
    child.on("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort)
      clearTimeout(killTimer)
      resolvePromise({ code, stdout, stderr })
    })
    child.stdin.on("error", () => undefined)
    child.stdin.end(options.stdin ?? "")
  })
}

function failure(command: string, result: CliResult): SupervisorCliError {
  const detail = result.stderr.trim() || result.stdout.trim() || "no output"
  const kind =
    result.code === 2 ? "rejected" : result.code === 3 ? "supervisor unavailable or failed" : `exit ${result.code}`
  return new SupervisorCliError(result.code, `${SUPERVISOR_BINARY} ${command}: ${kind}: ${detail}`)
}

function parseJson<T>(command: string, result: CliResult): T {
  try {
    return JSON.parse(result.stdout) as T
  } catch {
    throw failure(command, result)
  }
}

function acceptedBatchId(stderr: string): string | null {
  return /^batch (\S+):/m.exec(stderr)?.[1] ?? null
}

/**
 * Submit a batch and wait for it. Exit 0 and 1 both carry the receipt.
 * On abort the CLI cancels the batch; if it was accepted and the CLI did
 * not exit 130, the batch is cancelled here as well.
 */
export async function submitAndWait(
  spec: BatchSpec,
  requestId: string,
  options: { cwd?: string; signal?: AbortSignal } = {},
): Promise<BatchStatusReply> {
  if (options.signal?.aborted) throw new SupervisorCliError(130, "delegate aborted before submit")
  const result = await runCli(["submit", "--request-id", requestId, "-"], { ...options, stdin: JSON.stringify(spec) })
  if (options.signal?.aborted || result.code === 130) {
    const batchId = acceptedBatchId(result.stderr)
    if (batchId && result.code !== 130) await cancel("batch", batchId).catch(() => undefined)
    throw new SupervisorCliError(130, `delegate aborted${batchId ? `; batch ${batchId} cancelled` : ""}`)
  }
  if (result.code !== 0 && result.code !== 1) throw failure("submit", result)
  return parseJson<BatchStatusReply>("submit", result)
}

/** Submit a batch and return as soon as it is accepted. */
export async function submitDetached(spec: BatchSpec, requestId: string, cwd?: string): Promise<Accepted> {
  const result = await runCli(["submit", "--detach", "--request-id", requestId, "-"], { cwd, stdin: JSON.stringify(spec) })
  if (result.code !== 0) throw failure("submit --detach", result)
  return parseJson<Accepted>("submit --detach", result)
}

export async function status(kind: "run" | "batch", id: string): Promise<{ runs: SupervisorRunState[] }> {
  const result = await runCli(["status", kind, id])
  if (result.code !== 0) throw failure("status", result)
  return parseJson<{ runs: SupervisorRunState[] }>("status", result)
}

export async function cancel(kind: "run" | "batch", id: string): Promise<unknown> {
  const result = await runCli(["cancel", kind, id])
  if (result.code !== 0) throw failure("cancel", result)
  return parseJson<unknown>("cancel", result)
}
