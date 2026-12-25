import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { currentTmuxSession } from "./commands/cue-browser"
import { linkContext } from "./commands/context-pins"
import { INJECT_FLAG } from "./inject-flag"
import { isProjectContext } from "./lib/context-kind"
import { type BranchEntry, currentContext } from "./lib/current-context"
import type { SessionStateCtx } from "./lib/session-task"

type StartCtx = SessionStateCtx & {
  cwd: string
  sessionManager: { getBranch(): readonly BranchEntry[] }
}

export interface AutolinkDeps {
  tmuxSession: () => string | undefined
  isProject: (address: string) => boolean
  link: (pi: ExtensionAPI, ctx: StartCtx, address: string) => Promise<void>
}

const defaults: AutolinkDeps = {
  tmuxSession: currentTmuxSession,
  isProject: (address) => isProjectContext(address),
  link: linkContext,
}

/**
 * Link a fresh session started inside a project's tmux session (named
 * after the project context) to that project. Resumed, forked or
 * already linked sessions, and sessions started with --cue-inject,
 * keep their own context.
 */
export function registerProjectAutolink(pi: ExtensionAPI, deps: AutolinkDeps = defaults): void {
  pi.on("session_start", async (e, ctx) => {
    if (e.reason !== "startup" && e.reason !== "new") return
    const flag = pi.getFlag(INJECT_FLAG)
    if (typeof flag === "string" && flag !== "") return
    const start = ctx as unknown as StartCtx
    const branch = start.sessionManager.getBranch()
    if (branch.some((entry) => entry.type === "message")) return
    if (currentContext(branch)) return
    const session = deps.tmuxSession()
    if (!session || !deps.isProject(session)) return
    await deps.link(pi, start, session)
  })
}
