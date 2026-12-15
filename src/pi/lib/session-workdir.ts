import { execFile } from "node:child_process"
import { statSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { homedir } from "node:os"
import type { BranchEntry } from "./current-context"

/**
 * The session's working directory: the newest `custom` entry of this
 * type on the active branch, `data.path` an absolute directory. Without
 * one, or when the recorded directory is gone, the session works in its
 * anchor, the cwd pi recorded in the session header.
 */
export const SESSION_WORKDIR_TYPE = "cue-session-workdir"

/** Custom message telling the model the recorded workdir is gone. */
export const WORKDIR_NOTICE_TYPE = "cue-session-workdir-notice"

/** Custom message restating the workdir after compaction. */
export const WORKDIR_REMINDER_TYPE = "cue-session-workdir-reminder"

/** tmux window option carrying the session workdir, read by the statusline. */
export const TMUX_WORKDIR_OPTION = "@pi_workdir"

/** Tools whose relative `path` input resolves against the workdir. */
export const PATH_TOOLS = ["read", "edit", "write", "grep", "find", "ls"] as const

/** Tools that search the cwd when `path` is omitted. */
export const SEARCH_TOOLS = ["grep", "find", "ls"] as const

export interface SessionWorkdirData {
  path: string
}

export interface WorkdirCtx {
  cwd: string
  sessionManager?: object
}

interface WorkdirSession {
  getCwd?(): string
  getBranch?(): readonly BranchEntry[]
}

function sessionOf(ctx: WorkdirCtx): WorkdirSession {
  return (ctx.sessionManager ?? {}) as WorkdirSession
}

export function branchOf(ctx: WorkdirCtx): readonly BranchEntry[] {
  return sessionOf(ctx).getBranch?.() ?? []
}

export interface WorkdirState {
  workdir: string
  anchor: string
  recorded: string | undefined
  missing: boolean
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Path recorded by the newest workdir entry on the branch, if any. */
export function recordedWorkdir(branch: readonly BranchEntry[]): string | undefined {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i]!
    if (e.type !== "custom" || e.customType !== SESSION_WORKDIR_TYPE) continue
    const path = (e.data as Partial<SessionWorkdirData> | undefined)?.path
    return typeof path === "string" && isAbsolute(path) ? path : undefined
  }
  return undefined
}

export function anchorOf(ctx: WorkdirCtx): string {
  return sessionOf(ctx).getCwd?.() ?? ctx.cwd
}

export function workdirState(
  ctx: WorkdirCtx,
  exists: (path: string) => boolean = isDirectory,
): WorkdirState {
  const anchor = anchorOf(ctx)
  const recorded = recordedWorkdir(branchOf(ctx))
  if (recorded && exists(recorded)) return { workdir: recorded, anchor, recorded, missing: false }
  return { workdir: anchor, anchor, recorded, missing: recorded !== undefined }
}

/** Where the agent works: the recorded workdir, else the session anchor. */
export function currentWorkdir(ctx: WorkdirCtx): string {
  return workdirState(ctx).workdir
}

/** Resolve a user path ("~" expanded) against a base directory. */
export function resolveFrom(base: string, path: string): string {
  const p = path.trim()
  if (p === "~") return homedir()
  if (p.startsWith("~/")) return resolve(homedir(), p.slice(2))
  return resolve(base, p)
}

/**
 * Resolve a file tool `path` input against the workdir the way pi
 * resolves it against its cwd: one leading "@" stripped, "~" expanded,
 * whitespace kept.
 */
export function resolveToolPath(base: string, path: string): string {
  const p = path.startsWith("@") ? path.slice(1) : path
  if (p === "~") return homedir()
  if (p.startsWith("~/")) return resolve(homedir(), p.slice(2))
  return resolve(base, p)
}

/** Text the model sees when the workdir differs from the session's start directory. */
export function workdirNotice(workdir: string, anchor: string): string {
  return (
    `The working directory of this session is ${workdir}: bash and relative paths ` +
    `of the file tools run there. The <cwd> in the system prompt, ${anchor}, ` +
    "is where the session started."
  )
}

/**
 * Whether the model may no longer see where the session works: a
 * compaction lies between now and the newest workdir change or reminder.
 */
export function needsReminder(branch: readonly BranchEntry[]): boolean {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i]!
    if (e.type === "compaction") return true
    if (e.type === "custom" && e.customType === SESSION_WORKDIR_TYPE) return false
    if (e.type === "custom_message" && e.customType === WORKDIR_REMINDER_TYPE) return false
  }
  return false
}

/** Text the model sees when the recorded workdir no longer exists. */
export function missingNotice(recorded: string, anchor: string): string {
  return (
    `The session workdir ${recorded} no longer exists; ` +
    `the session fell back to its anchor ${anchor}. ` +
    "bash and relative file paths now run there. " +
    "Use the workdir tool to choose another directory."
  )
}

/**
 * Publish the workdir on the tmux window and refresh the status line.
 * Only the interactive pi owning the pane publishes.
 */
export function publishTmuxWorkdir(
  workdir: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  run: (args: string[]) => void = (args) => {
    execFile("tmux", args, () => {})
  },
  tty: boolean = process.stdout.isTTY === true,
): void {
  if (!env.TMUX || !env.TMUX_PANE || !tty) return
  const pane = env.TMUX_PANE
  const set = workdir
    ? ["set-option", "-wq", "-t", pane, TMUX_WORKDIR_OPTION, workdir]
    : ["set-option", "-wqu", "-t", pane, TMUX_WORKDIR_OPTION]
  run([...set, ";", "refresh-client", "-S"])
}
