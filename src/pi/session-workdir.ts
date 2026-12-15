import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import type { BranchEntry } from "./lib/current-context"
import {
  branchOf,
  currentWorkdir,
  anchorOf,
  isDirectory,
  missingNotice,
  needsReminder,
  PATH_TOOLS,
  publishTmuxWorkdir,
  resolveFrom,
  resolveToolPath,
  SEARCH_TOOLS,
  SESSION_WORKDIR_TYPE,
  type SessionWorkdirData,
  type WorkdirCtx,
  WORKDIR_NOTICE_TYPE,
  WORKDIR_REMINDER_TYPE,
  workdirNotice,
  workdirState,
  type WorkdirState,
} from "./lib/session-workdir"

const parameters = Type.Object({
  path: Type.String({
    description:
      "Directory to work in. Relative paths resolve against the current " +
      "workdir; '~' expands to the home directory.",
  }),
})

function switchText(target: string, previous: string, anchor: string): string {
  const text = `Workdir is now ${target} (was ${previous}).`
  return target === anchor ? text : `${text} ${workdirNotice(target, anchor)}`
}

export function workdirTool(pi: ExtensionAPI): ToolDefinition<typeof parameters> {
  return {
    name: "workdir",
    label: "workdir",
    description:
      "Set the directory this session works in: the repository or worktree " +
      "where the current context or task lives. bash, relative paths of the " +
      "file tools and the cue tools run there from now on, and the setting " +
      "persists across turns and resume. Change it only when the work itself " +
      "moves, such as starting on a task in another repository or entering " +
      "its worktree. For a single command elsewhere, keep using cd within " +
      "that bash call, or git -C / cue -C.",
    parameters,
    executionMode: "sequential",
    async execute(_toolCallId, args, _signal, _onUpdate, ctx) {
      const previous = currentWorkdir(ctx)
      const target = resolveFrom(previous, args.path)
      if (!isDirectory(target)) throw new Error(`not a directory: ${target}`)
      const data: SessionWorkdirData = { path: target }
      pi.appendEntry(SESSION_WORKDIR_TYPE, data)
      publishTmuxWorkdir(target)
      return {
        content: [{ type: "text", text: switchText(target, previous, anchorOf(ctx)) }],
        details: { path: target, previous },
      }
    },
  }
}

function noticeShown(branch: readonly BranchEntry[], recorded: string): boolean {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i]!
    if (e.type === "custom" && e.customType === SESSION_WORKDIR_TYPE) return false
    if (e.type === "custom_message" && e.customType === WORKDIR_NOTICE_TYPE) {
      return (e.details as { path?: string } | undefined)?.path === recorded
    }
  }
  return false
}

function sync(pi: ExtensionAPI, ctx: WorkdirCtx): WorkdirState {
  const state = workdirState(ctx)
  publishTmuxWorkdir(state.workdir)
  if (!state.missing || !state.recorded) return state
  if (noticeShown(branchOf(ctx), state.recorded)) return state
  pi.sendMessage({
    customType: WORKDIR_NOTICE_TYPE,
    content: missingNotice(state.recorded, state.anchor),
    display: true,
    details: { path: state.recorded, anchor: state.anchor },
  })
  return state
}

/**
 * Register the `workdir` tool and keep everything that resolves paths on
 * the session workdir: relative paths of the file tools and the tmux
 * window option. The system prompt keeps the start directory, so a switch
 * never invalidates the prompt cache; the model learns the workdir from
 * the tool result, and from a reminder after compaction. The bash override in
 * agent-actor reads the same workdir.
 */
export function registerSessionWorkdir(pi: ExtensionAPI): void {
  pi.registerTool(workdirTool(pi))

  pi.on("tool_call", async (event, ctx) => {
    if (!(PATH_TOOLS as readonly string[]).includes(event.toolName)) return
    const input = event.input as { path?: unknown }
    if (typeof input.path !== "string" || input.path === "") {
      if ((SEARCH_TOOLS as readonly string[]).includes(event.toolName)) input.path = currentWorkdir(ctx)
      return
    }
    input.path = resolveToolPath(currentWorkdir(ctx), input.path)
  })

  pi.on("before_agent_start", async (_event, ctx) => {
    const state = sync(pi, ctx)
    if (state.missing || state.workdir === state.anchor || !needsReminder(branchOf(ctx))) return undefined
    return {
      message: {
        customType: WORKDIR_REMINDER_TYPE,
        content: workdirNotice(state.workdir, state.anchor),
        display: true,
        details: { path: state.workdir },
      },
    }
  })

  pi.on("session_start", async (_e, ctx) => {
    sync(pi, ctx)
  })
  pi.on("session_tree", async (_e, ctx) => {
    sync(pi, ctx)
  })
  pi.on("session_shutdown", async (event) => {
    if (event.reason === "quit") publishTmuxWorkdir(undefined)
  })
}
