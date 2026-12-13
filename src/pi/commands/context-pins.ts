import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { recordActivity, type ActivityCtx } from "../lib/activity"
import { exploreContext } from "../lib/context-explore"
import {
  CUE_CONTEXT_TYPE,
  type CueContextDetails,
  slugOf,
} from "../lib/current-context"
import { applyContextName } from "../session-name"
import {
  clearTaskOutside,
  type SessionStateCtx,
  setSessionTask,
  syncSessionState,
} from "../lib/session-task"
import { summarizeInjection } from "../injection-render"
import { parseTree, treePrefix, type TreeEntry } from "../lib/context-tree"
import { fuzzySelect, type PickItem } from "../lib/fuzzy-select"
import { formatGitContext, gitContext } from "../lib/git-context"
import { composeMessage, cueBestEffort } from "./common"
import { currentWorkdir } from "../lib/session-workdir"

/**
 * Gather the orientation block for a context: the session facts (header,
 * pwd, git) followed by the context itself as cue-context-explore shows it
 * at working detail. Queries pass the full canonical address, so contexts
 * outside the cwd scope resolve.
 */
export async function contextOrientation(
  pi: ExtensionAPI,
  cwd: string,
  address: string,
): Promise<string> {
  const git = formatGitContext(await gitContext(pi, cwd))
  const explored = await exploreContext(pi, cwd, address, "working")
    .catch(() => "")
  return composeMessage([
    `Active cue context for this session: ${slugOf(address)}`,
    `PWD: ${cwd}`,
    git,
    explored,
  ])
}

/**
 * Inject a context into the session without starting a turn. Sent while
 * idle with no delivery options, pi persists it as a displayed
 * custom_message entry immediately (`deliverAs: "nextTurn"` would hold it
 * in memory, unseen and unpersisted, until the next prompt). A selected
 * hand-off (its address and rendered briefing) or task (its address and
 * full body) follows the orientation, and an optional note comes last.
 * A task also becomes the session's active task: the entry is appended
 * after the orientation message, so the session is born with it.
 */
export async function injectContext(
  pi: ExtensionAPI,
  ctx: ActivityCtx & SessionStateCtx,
  address: string,
  note?: string,
  handoff?: { address: string; briefing: string },
  task?: { address: string; briefing: string },
): Promise<void> {
  const orientation = await contextOrientation(pi, currentWorkdir(ctx), address)
  clearTaskOutside(pi, ctx, address)
  const content = [orientation, task?.briefing, handoff?.briefing, note].filter(Boolean).join("\n\n")
  const details: CueContextDetails = { address, summary: summarizeInjection(content) }
  pi.sendMessage({
    customType: CUE_CONTEXT_TYPE,
    content,
    display: true,
    details,
  })
  pi.events.emit("cue:context-linked", { address })
  if (task) setSessionTask(pi, ctx, task.address, "session_birth")
  syncSessionState(ctx)
  const naming = applyContextName(pi, address)
  await recordActivity(pi, ctx, address, "session_associated", {
    method: "inject",
    ...(handoff ? { handoff: handoff.address } : {}),
    ...(task ? { task: task.address } : {}),
  })
  await naming
}

/**
 * Associate a context with the session without telling the model: a
 * `custom` session entry (never in the LLM context) records it for
 * currentContext, and the session and tmux window take its slug.
 * Every association, re-selecting the current context included, is
 * recorded as session_associated in the selected context. Safe
 * while the agent is busy since the conversation is untouched.
 */
export async function linkContext(
  pi: ExtensionAPI,
  ctx: ActivityCtx & SessionStateCtx,
  address: string,
): Promise<void> {
  const data: CueContextDetails = { address }
  clearTaskOutside(pi, ctx, address)
  pi.appendEntry(CUE_CONTEXT_TYPE, data)
  pi.events.emit("cue:context-linked", { address })
  syncSessionState(ctx)
  const naming = applyContextName(pi, address)
  await recordActivity(pi, ctx, address, "session_associated", {
    method: "link",
  })
  await naming
}

/**
 * Picker items for pinned contexts, as a parent-child tree like
 * cue.nvim's pins picker. Values are addresses (slugs may repeat across
 * scopes); labels are the tree-indented slugs.
 *
 * When pins span multiple scopes (custom scope in a coordination
 * workspace), every row gains the scope as a muted right column and
 * the fuzzy haystack includes it, so bare slugs stay unambiguous and
 * typing a repo name narrows to that repo's pins. Single-scope lists
 * render exactly as before.
 */
export function pinItems(entries: readonly TreeEntry[]): PickItem[] {
  const scopes = new Set(
    entries.map((e) => e.address.slice(0, e.address.length - e.slug.length - 1)),
  )
  const mixed = scopes.size > 1
  return entries.map((e) => ({
    value: e.address,
    text: mixed ? `${e.slug} ${e.address}` : e.slug,
    label: treePrefix(e) + e.slug,
    flat: e.slug,
    ...(mixed ? { right: e.address.slice(0, e.address.length - e.slug.length - 1) } : {}),
  }))
}

async function handler(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  const entries = parseTree(
    await cueBestEffort(pi, currentWorkdir(ctx), [
      "context",
      "tree",
      "--pinned",
      "--sort",
      "recency",
      "--json",
    ]),
  )
  if (entries.length === 0) {
    ctx.ui.notify("cue: no pinned contexts in this scope", "info")
    return
  }
  const choice = await fuzzySelect(ctx.ui, "Cue context", pinItems(entries), {
    submitHint: "inject",
    altHint: "link only",
  })
  if (!choice) return
  if (choice.action === "alt") {
    await linkContext(pi, ctx, choice.value)
    return
  }
  if (!ctx.isIdle()) {
    ctx.ui.notify(
      "cue: wait for the agent to finish to inject (alt+enter links only)",
      "warning",
    )
    return
  }
  await injectContext(pi, ctx, choice.value)
}

/**
 * Register `/cue:context:pins`: pick a pinned context and inject it
 * (enter) or only link it to the session (alt+enter). Its former alt+c
 * shortcut now opens the full-screen browser (./cue-browser.ts).
 */
export function registerContextPinsCommand(pi: ExtensionAPI): void {
  pi.registerCommand("cue:context:pins", {
    description:
      "Pick a pinned cue context: enter injects it, alt+enter only links it",
    handler: async (_args, ctx) => handler(pi, ctx),
  })
}
