import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { CUE_CONTEXT_TYPE, currentContext, type CueContextDetails } from "./lib/current-context"
import {
  currentTask,
  SESSION_TASK_TYPE,
  type SessionStateCtx,
  type SessionTaskData,
  syncSessionState,
  taskContextOf,
} from "./lib/session-task"
import { currentProject, markProjectContext, setSessionProject } from "./lib/session-project"
import { applyContextName } from "./session-name"

export const MOVED_EVENT = "cue:moved"

export interface MovedData {
  kind: "context" | "artifact"
  old: string
  new: string
  note(line: string): void
}

/** Where `address` lives after `old` moved to `next`, or undefined when unaffected. */
export function movedAddress(address: string, old: string, next: string): string | undefined {
  if (address === old) return next
  if (address.startsWith(`${old}/`)) return next + address.slice(old.length)
  return undefined
}

/** The session's context and active task after a move, or undefined when neither moved. */
export function relinkTarget(
  context: string | undefined,
  task: string | undefined,
  moved: Pick<MovedData, "kind" | "old" | "new">,
): { context: string; task?: string | null } | undefined {
  const nextTask = task ? movedAddress(task, moved.old, moved.new) : undefined
  if (nextTask) {
    const target = taskContextOf(nextTask)
    if (target) return { context: target, task: nextTask }
    return context ? { context, task: null } : undefined
  }
  if (moved.kind !== "context" || !context) return undefined
  const target = movedAddress(context, moved.old, moved.new)
  return target ? { context: target } : undefined
}

/**
 * Follow store moves of the linked context or the active task: append
 * the new context link and task, resync env, footer, tmux window and
 * subscription, and leave one line for the agent. No task_set is
 * published; nothing changed but names.
 */
export function registerSessionMove(pi: ExtensionAPI, env: NodeJS.ProcessEnv = process.env): void {
  let ctx: SessionStateCtx | undefined
  pi.on("session_start", (_e, c) => { ctx = c })
  pi.on("before_agent_start", (_e, c) => { ctx = c })
  pi.on("session_shutdown", () => { ctx = undefined })
  pi.events.on(MOVED_EVENT, (data: unknown) => {
    const moved = data as MovedData
    if (!ctx) return
    const branch = ctx.sessionManager.getBranch()
    const context = currentContext(branch)
    if (moved.kind === "context" && currentProject(branch) === moved.old) {
      setSessionProject(pi, branch, moved.new)
    }
    const target = relinkTarget(context, currentTask(branch), moved)
    if (!target) return
    if (target.context !== context) {
      markProjectContext(pi, ctx.sessionManager.getBranch(), target.context)
      pi.appendEntry(CUE_CONTEXT_TYPE, { address: target.context } satisfies CueContextDetails)
    }
    if (target.task !== undefined) pi.appendEntry(SESSION_TASK_TYPE, { address: target.task } satisfies SessionTaskData)
    syncSessionState(ctx, env)
    if (target.context !== context) {
      pi.events.emit("cue:context-linked", { address: target.context })
      void applyContextName(pi, target.context, env)
    }
    if (target.task === null) {
      moved.note(`[cue] active task cleared: ${moved.old} moved to ${moved.new}`)
      return
    }
    const what = target.task ? `${target.context}, active task ${target.task}` : target.context
    moved.note(`[cue] session relinked after move: ${what}`)
  })
}
