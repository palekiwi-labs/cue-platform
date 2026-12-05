import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { execFile } from "node:child_process"
import { type BranchEntry, currentContext, slugOf } from "./current-context"
import { taskKind } from "./task-kind"

/**
 * The session's active task: the newest `custom` entry of this type on
 * the active branch. `data.address` is the task's canonical address, or
 * null when the task was cleared. A task only counts while its context
 * is the session's current context.
 */
export const SESSION_TASK_TYPE = "cue-session-task"

/** Environment variable carrying the active task address to child processes. */
export const TASK_ENV = "CUE_TASK"

/** tmux window option carrying the active task slug, read by the window picker. */
export const TMUX_TASK_OPTION = "@pi_task"

/** tmux window option carrying the canonical address of the session's context. */
export const TMUX_CONTEXT_OPTION = "@pi_context"

/** Footer status key for the session's context and task. */
export const SESSION_STATUS_KEY = "cue-session"

export interface SessionTaskData {
  address: string | null
}

/**
 * Context address of a canonical task address
 * (`<org>/<repo>/<context>/task/<name>`), or undefined when the address
 * does not name a task.
 */
export function taskContextOf(address: string): string | undefined {
  const parts = address.trim().split("/").filter((p) => p !== "")
  if (parts.length < 5 || parts[3] !== "task") return undefined
  if (parts.some((p) => p === "." || p === "..")) return undefined
  return parts.slice(0, 3).join("/")
}

/** Normalised canonical task address, or undefined when not a task address. */
export function normalizeTaskAddress(address: string): string | undefined {
  if (!taskContextOf(address)) return undefined
  return address.trim().split("/").filter((p) => p !== "").join("/")
}

/** Active task on the branch, or undefined when none is set or it is stale. */
export function currentTask(branch: readonly BranchEntry[]): string | undefined {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i]!
    if (e.type !== "custom" || e.customType !== SESSION_TASK_TYPE) continue
    const address = (e.data as Partial<SessionTaskData> | undefined)?.address
    if (typeof address !== "string" || address === "") return undefined
    return taskContextOf(address) === currentContext(branch) ? address : undefined
  }
  return undefined
}

/** Footer text: context slug, plus the task slug and kind when a task is active. */
export function sessionStatusText(
  context: string | undefined,
  task: string | undefined,
  kind?: string,
): string | undefined {
  if (!context) return undefined
  if (!task) return slugOf(context)
  const text = `${slugOf(context)} / ${taskSlug(task)}`
  return kind ? `${text} [${kind}]` : text
}

export interface SessionStateCtx {
  hasUI?: boolean
  ui?: {
    setStatus(key: string, text: string | undefined): void
    theme?: { fg(color: "error", text: string): string }
  }
  sessionManager: { getBranch(): readonly BranchEntry[]; getSessionId?(): string }
}

/**
 * Bring the environment and footer in line with the branch: CUE_TASK
 * holds the active task (unset without one) and the footer shows the
 * context and task, or a red "no context".
 */
export function syncSessionState(
  ctx: SessionStateCtx,
  env: NodeJS.ProcessEnv = process.env,
  kindOf: (task: string) => string | undefined = taskKind,
): void {
  const branch = ctx.sessionManager.getBranch()
  const task = currentTask(branch)
  if (task) env[TASK_ENV] = task
  else delete env[TASK_ENV]
  publishTmuxSession(currentContext(branch), task, env)
  if (!ctx.hasUI || !ctx.ui) return
  const text =
    sessionStatusText(currentContext(branch), task, task ? kindOf(task) : undefined) ??
    (ctx.ui.theme ? ctx.ui.theme.fg("error", "no context") : "no context")
  ctx.ui.setStatus(SESSION_STATUS_KEY, text)
}

/** Why the active task was set: picked interactively, or at session birth. */
export type TaskSetReason = "selection" | "session_birth"

/**
 * Record the active task (null clears it) and resync env and footer.
 * A genuine set also emits `cue:task-set` for the NATS publisher; the
 * event carries the session id so other sessions can attribute it.
 */
export function setSessionTask(
  pi: ExtensionAPI,
  ctx: SessionStateCtx,
  address: string | null,
  reason: TaskSetReason = "selection",
  actor?: string,
): void {
  const previous = currentTask(ctx.sessionManager.getBranch())
  const data: SessionTaskData = { address }
  pi.appendEntry(SESSION_TASK_TYPE, data)
  syncSessionState(ctx)
  if (address !== null && previous !== address) {
    pi.events.emit("cue:task-set", {
      address,
      sessionId: ctx.sessionManager.getSessionId?.(),
      reason,
      ...(actor ? { actor } : {}),
    })
  }
}

/**
 * Clear the active task when the session is about to associate a
 * different context, so relinking the task's old context later does
 * not bring the task back.
 */
export function clearTaskOutside(
  pi: ExtensionAPI,
  ctx: SessionStateCtx,
  context: string,
): void {
  const task = currentTask(ctx.sessionManager.getBranch())
  if (task && taskContextOf(task) !== context) {
    pi.appendEntry(SESSION_TASK_TYPE, { address: null } satisfies SessionTaskData)
  }
}

/**
 * Why linking `context` must be refused, or undefined when it may
 * proceed: a session with an active task stays in the task's context
 * until the task is cleared.
 */
export function linkGuardError(
  branch: readonly BranchEntry[],
  context: string,
): string | undefined {
  const task = currentTask(branch)
  if (!task || taskContextOf(task) === context) return undefined
  return (
    `active task ${task} belongs to ${taskContextOf(task)}; ` +
    "clear it first (cue-session-task with no address) or set a task in " +
    `${context} instead`
  )
}

/** Task slug for display: the task file name without `.md`. */
export function taskSlug(address: string): string {
  return slugOf(address).replace(/\.md$/, "")
}

/**
 * Publish the context address and active task slug on the tmux window,
 * unsetting each option that has no value. Only the interactive pi
 * owning the pane publishes: child pi processes inherit TMUX_PANE and
 * would overwrite the parent's values.
 */
export function publishTmuxSession(
  context: string | undefined,
  task: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  run: (args: string[]) => void = (args) => {
    execFile("tmux", args, () => {})
  },
): void {
  if (!env.TMUX || !env.TMUX_PANE || !process.stdout.isTTY) return
  const pane = env.TMUX_PANE
  const set = (option: string, value: string | undefined) =>
    run(
      value
        ? ["set-option", "-wq", "-t", pane, option, value]
        : ["set-option", "-wqu", "-t", pane, option],
    )
  set(TMUX_CONTEXT_OPTION, context)
  set(TMUX_TASK_OPTION, task ? taskSlug(task) : undefined)
}
