import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { KV } from "@nats-io/kv"
import { ENV_ALLOWLIST } from "../supervisor/launch"
import type { NatsSettings } from "./infra"
import { mutateRecord, readRecord } from "./records"
import { headOf } from "./report"
import { sessionId, unitName, type ThreadRecord } from "./schema"

export const DEFAULT_TIMEOUT_SEC = 3_600

export function stateRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CUE_THREAD_STATE) return env.CUE_THREAD_STATE
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "cue-threads")
}

export function threadDir(root: string, threadId: string): string {
  return join(root, threadId)
}

export function runDir(root: string, threadId: string, runId: string): string {
  return join(threadDir(root, threadId), "runs", runId)
}

export function newId(): string {
  return `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`
}

export interface LaunchConfig {
  root: string
  nats: NatsSettings
  piPath: string
  piArgs: string[]
  hookCommand: string[]
  env: NodeJS.ProcessEnv
}

export interface TurnUnit {
  threadId: string
  runId: string
  session: number
  cwd: string
  prompt: string
  timeoutSec: number
}

/**
 * Quotes one argument for an Exec line: systemd splits on spaces and expands
 * `$` and `%` specifiers, so both are doubled. In a replacement string `$$`
 * is one literal `$`, hence `$$$$` for `$$`.
 */
export function quoteExec(arg: string): string {
  return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "$$$$").replace(/%/g, "%%")}"`
}

export function turnArgv(config: LaunchConfig, turn: TurnUnit): string[] {
  const dir = runDir(config.root, turn.threadId, turn.runId)
  const reportPath = join(dir, "report.json")
  // Name-only --setenv copies values from systemd-run's environment, keeping keys off the command line.
  // The NATS settings are set explicitly below, so the hook reaches the same server and domain as the launcher.
  const forwarded = ENV_ALLOWLIST.filter(
    (name) => name !== "CUE_NATS_URL" && name !== "CUE_NATS_JS_DOMAIN" && config.env[name] !== undefined,
  ).map((name) => `--setenv=${name}`)
  const hook = [...config.hookCommand, turn.threadId, turn.runId, reportPath].map(quoteExec).join(" ")
  return [
    "systemd-run",
    "--user",
    "--quiet",
    "--collect",
    "--expand-environment=no",
    `--unit=${unitName(turn.threadId, turn.runId)}`,
    `--working-directory=${turn.cwd}`,
    ...forwarded,
    `--setenv=CUE_THREAD_ID=${turn.threadId}`,
    `--setenv=CUE_RUN_ID=${turn.runId}`,
    `--setenv=CUE_REPORT_PATH=${reportPath}`,
    `--setenv=CUE_NATS_URL=${config.nats.url}`,
    `--setenv=CUE_NATS_JS_DOMAIN=${config.nats.domain ?? ""}`,
    "--property=KillMode=control-group",
    // Bounds the stop phase, including the hook's publish retries.
    "--property=TimeoutStopSec=30",
    `--property=RuntimeMaxSec=${turn.timeoutSec}`,
    `--property=StandardOutput=file:${join(dir, "stdout.log")}`,
    `--property=StandardError=file:${join(dir, "stderr.log")}`,
    `--property=ExecStopPost=${hook}`,
    config.piPath,
    "--print",
    "--session-dir",
    join(threadDir(config.root, turn.threadId), "session"),
    "--session-id",
    sessionId(turn.threadId, turn.session),
    ...config.piArgs,
    "--",
    turn.prompt,
  ]
}

export type LaunchUnit = (argv: string[], env: NodeJS.ProcessEnv) => void

export const systemdRun: LaunchUnit = (argv, env) => {
  execFileSync(argv[0]!, argv.slice(1), { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" })
}

export class ThreadBusy extends Error {}
export class ThreadNotFound extends Error {}

export function assertTimeout(value: number): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`timeoutSec must be a positive integer, got ${value}`)
}

/**
 * Moves the thread from idle to running by compare-and-set and starts the
 * turn unit; `newSession` starts the turn in a new session in the same write.
 * A failed systemd-run puts the record back and rethrows.
 */
export async function startTurn(
  kv: KV,
  config: LaunchConfig,
  threadId: string,
  prompt: string,
  options: {
    timeoutSec?: number
    newSession?: boolean
    now?: () => number
    launchUnit?: LaunchUnit
    readHead?: (cwd: string) => string | undefined
  } = {},
): Promise<{ record: ThreadRecord; runId: string }> {
  const now = options.now ?? Date.now
  const runId = newId()
  const timeoutSec = options.timeoutSec ?? DEFAULT_TIMEOUT_SEC
  const unit = unitName(threadId, runId)
  assertTimeout(timeoutSec)
  // git runs once before the compare-and-set loop; the worktree of a thread never changes.
  const existing = await readRecord(kv, threadId)
  const startHead = existing ? (options.readHead ?? headOf)(existing.record.cwd) : undefined
  const claimed = await mutateRecord(kv, threadId, (record) =>
    record.state === "idle"
      ? {
          ...record,
          state: "running",
          session: options.newSession ? record.session + 1 : record.session,
          updatedAt: now(),
          run: { runId, unit, startedAt: now(), timeoutSec, ...(startHead ? { startHead } : {}) },
        }
      : null,
  )
  if (!claimed) throw new ThreadNotFound(`thread ${threadId} not found`)
  // mutateRecord returns the record unchanged when it was not idle, so another run id means busy.
  if (claimed.record.run?.runId !== runId) {
    throw new ThreadBusy(`thread ${threadId} is running turn ${claimed.record.run?.runId ?? "?"}`)
  }
  try {
    mkdirSync(runDir(config.root, threadId, runId), { recursive: true })
    const argv = turnArgv(config, { threadId, runId, session: claimed.record.session, cwd: claimed.record.cwd, prompt, timeoutSec })
    ;(options.launchUnit ?? systemdRun)(argv, config.env)
  } catch (error) {
    // The claim already counted a new session; undo it so the next turn resumes the old one.
    const session = claimed.record.session
    await mutateRecord(kv, threadId, (record) =>
      record.run?.runId === runId
        ? { ...record, state: "idle", run: undefined, session: options.newSession ? session - 1 : session, updatedAt: now() }
        : null,
    )
    const stderr = (error as { stderr?: string }).stderr?.trim()
    throw new Error(`starting turn of thread ${threadId} failed: ${stderr || (error as Error).message}`)
  }
  return { record: claimed.record, runId }
}
