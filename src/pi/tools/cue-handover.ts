import { randomUUID } from "node:crypto"
import { existsSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import type { SessionHandoverData } from "../../nats/handover-events"
import { AGENT_ACTOR } from "../../nats/store-events"
import { agentEnv } from "../agent-actor"
import { injectArgs } from "../commands/context-inject"
import { originScope, recordActivity } from "../lib/activity"
import { provenanceFlags } from "../lib/cue-args"
import { runCue } from "../lib/cue-exec"
import { normalizeTaskAddress, taskContextOf, taskSlug } from "../lib/session-task"
import { storeRoot } from "../lib/store-root"
import { withTempFile } from "../lib/temp"
import { currentWorkdir, resolveFrom } from "../lib/session-workdir"

const parameters = Type.Object({
  task: Type.String({
    description:
      "Canonical task address (<org>/<repo>/<context>/task/<name>.md). " +
      "Becomes the successor's active task; its context is the successor's context.",
  }),
  handoff: Type.String({
    description:
      "Hand-off content, written like a hand-off trace: state and the first " +
      "next step, then pointers by canonical address. Saved as " +
      "trace/handoff-<task>-<timestamp>.md in the task's context and injected " +
      "into the successor as its selected hand-off.",
  }),
  description: Type.String({
    description: "Short session description shown in session browsers.",
  }),
  prompt: Type.Optional(
    Type.String({
      description:
        "User message submitted to the successor after the injection. " +
        "Default: reply with understanding, approach and open questions, " +
        "then wait for confirmation.",
    }),
  ),
  dir: Type.Optional(
    Type.String({
      description: "Successor working directory. Default: this session's cwd.",
    }),
  ),
})

/** Milliseconds a successor must survive to count as started. */
export const LIVENESS_MS = 5000

/** Orientation message submitted to a successor when no prompt is given. */
export function defaultPrompt(task: string): string {
  return [
    `Let's work on ${task}.`,
    "Read it and whatever it links to that you need. Then reply with:\n" +
      "- your understanding of the goal and the completion condition\n" +
      "- the approach you propose\n" +
      "- open questions or anything that looks off",
    "Wait for my confirmation before changing anything.",
  ].join("\n\n")
}

/** Hand-off trace file name for a task: `handoff-<task>-<YYYYMMDD-HHMM>` (UTC). */
export function handoffName(task: string, now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 13).replace("T", "-")
  return `handoff-${taskSlug(task)}-${stamp}.md`
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`

export interface Launch {
  dir: string
  sessionId: string
  description: string
  context: string
  task: string
  handoff: string
  prompt: string
  statusFile: string
}

/**
 * Shell command for the successor's tmux window: pi under the direnv
 * environment of dir, with a fixed session id and three startup
 * messages (describe, inject, prompt). The exit status lands in
 * statusFile; on failure the window waits for enter so the error stays
 * readable.
 */
export function successorCommand(l: Launch): string {
  const pi = [
    "direnv", "exec", shellQuote(l.dir), "pi",
    "--session-id", shellQuote(l.sessionId),
    shellQuote(`/describe ${l.description}`),
    shellQuote(`/cue:context:inject ${injectArgs(l.context, { task: l.task, handoff: l.handoff })}`),
    shellQuote(l.prompt),
  ].join(" ")
  return (
    `${pi}; s=$?; echo $s > ${shellQuote(l.statusFile)}; ` +
    `[ $s -eq 0 ] || { echo; echo "pi exited with status $s; press enter to close"; read -r _; }`
  )
}

/** tmux argv opening the successor window in the background, printing its pane id. */
export function tmuxArgs(l: Launch): string[] {
  return ["new-window", "-d", "-P", "-F", "#{pane_id}", "-c", l.dir, successorCommand(l)]
}

export interface HandoverArgs {
  task: string
  handoff: string
  description: string
  prompt?: string
  dir?: string
}

export interface HandoverCtx {
  cwd: string
  hasUI: boolean
  ui: {
    confirm(title: string, message: string): Promise<boolean>
    notify(message: string, level?: "info" | "warning" | "error"): void
  }
  sessionManager: { getSessionId(): string }
}

export interface HandoverDeps {
  env: NodeJS.ProcessEnv
  root: (cwd: string) => string
  now: () => Date
  newId: () => string
  sleep: (ms: number) => Promise<void>
  statusFile: () => string
}

export const defaultDeps = (): HandoverDeps => ({
  env: process.env,
  root: storeRoot,
  now: () => new Date(),
  newId: randomUUID,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  statusFile: () => join(tmpdir(), `cue-handover-${randomUUID()}`),
})

export interface HandoverResult {
  text: string
  details: { task: string; handoff?: string; sessionId?: string; pane?: string; declined?: boolean }
}

async function gitOut(pi: ExtensionAPI, dir: string, args: string[]): Promise<string | null> {
  try {
    const r = await pi.exec("git", args, { cwd: dir })
    return r.code === 0 ? r.stdout.trim() || null : null
  } catch {
    return null
  }
}

/**
 * `--frontmatter` flags naming the revision of dir's checkout, which the
 * hand-off trace is about. cue requires them when the task's scope is not
 * the checkout's own; outside git none are passed and cue decides.
 */
export async function revisionFlags(pi: ExtensionAPI, dir: string): Promise<string[]> {
  const origin = await gitOut(pi, dir, ["remote", "get-url", "origin"])
  const repo = origin ? originScope(origin) : null
  const hash = await gitOut(pi, dir, ["rev-parse", "--short", "HEAD"])
  if (!repo || !hash) return []
  return ["--frontmatter", `repo_id=${repo}`, "--frontmatter", `commit_hash=${hash}`]
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Hand over to a successor session: after the operator confirms, save
 * the hand-off trace in the task's context and open pi in a background
 * tmux window with the task and the hand-off injected and the prompt
 * submitted. Once the successor survives LIVENESS_MS, records a
 * session_handover activity in the task's context and emits
 * `cue:session-handover` for the NATS publisher. Throws when a check
 * fails or pi exits within LIVENESS_MS.
 */
export async function handover(
  pi: ExtensionAPI,
  ctx: HandoverCtx,
  args: HandoverArgs,
  toolCallId: string,
  deps: HandoverDeps = defaultDeps(),
): Promise<HandoverResult> {
  if (!deps.env.TMUX) throw new Error("cue-handover: not inside tmux")
  if (!ctx.hasUI) throw new Error("cue-handover: no UI to confirm the hand-over")
  const task = normalizeTaskAddress(args.task)
  if (!task) {
    throw new Error(
      `cue-handover: not a task address: ${args.task} (expected <org>/<repo>/<context>/task/<name>.md)`,
    )
  }
  const store = deps.root(currentWorkdir(ctx))
  if (!existsSync(join(store, task))) throw new Error(`cue-handover: no such task: ${task} (store ${store})`)
  const description = args.description.trim()
  if (!description) throw new Error("cue-handover: description is empty")
  if (!args.handoff.trim()) throw new Error("cue-handover: hand-off content is empty")
  const dir = args.dir?.trim() ? resolveFrom(currentWorkdir(ctx), args.dir) : currentWorkdir(ctx)
  if (!isDir(dir)) throw new Error(`cue-handover: no such directory: ${dir}`)

  const context = taskContextOf(task)!
  const name = handoffName(task, deps.now())
  const ok = await ctx.ui.confirm(
    "Hand over to a new session?",
    [`task: ${task}`, `description: ${description}`, `dir: ${dir}`, `hand-off: trace/${name}`].join("\n"),
  )
  if (!ok) {
    return {
      text: "Hand-over declined by the operator: no trace written, no session started.",
      details: { task, declined: true },
    }
  }

  const revision = await revisionFlags(pi, dir)
  await withTempFile(args.handoff, "cue-handover", "md", (file) =>
    runCue(
      pi,
      [
        "add", "--dir", dir, "--context", context,
        ...provenanceFlags(ctx.sessionManager.getSessionId()),
        "--frontmatter", `refs=${task}`,
        ...revision,
        "--type", "trace", "--file", file, name,
      ],
      currentWorkdir(ctx),
      agentEnv(toolCallId),
    ),
  )
  const handoff = `${context}/trace/${name}`

  const launch: Launch = {
    dir,
    sessionId: deps.newId(),
    description,
    context,
    task,
    handoff,
    prompt: args.prompt?.trim() || defaultPrompt(task),
    statusFile: deps.statusFile(),
  }
  const r = await pi.exec("tmux", tmuxArgs(launch), { cwd: dir })
  if (r.code !== 0) {
    throw new Error(
      `cue-handover: tmux new-window failed: ${(r.stderr || r.stdout).trim() || `exit ${r.code}`} ` +
        `(hand-off ${handoff} saved)`,
    )
  }
  const pane = r.stdout.trim()
  await deps.sleep(LIVENESS_MS)
  if (existsSync(launch.statusFile)) {
    const status = readFileSync(launch.statusFile, "utf8").trim()
    rmSync(launch.statusFile, { force: true })
    throw new Error(
      `cue-handover: pi exited early with status ${status} (window ${pane} kept open); ` +
        `successor not started; hand-off ${handoff} saved`,
    )
  }
  const from = ctx.sessionManager.getSessionId()
  await recordActivity(pi, ctx, context, "session_handover", {
    task,
    handoff,
    from,
    to: launch.sessionId,
    pane,
    dir,
  })
  pi.events.emit("cue:session-handover", {
    task,
    handoff,
    from,
    to: launch.sessionId,
    actor: AGENT_ACTOR,
  } satisfies SessionHandoverData)
  return {
    text:
      `Started successor session ${launch.sessionId} in pane ${pane} (${dir}, not focused) ` +
      `on ${task} with hand-off ${handoff}.`,
    details: { task, handoff, sessionId: launch.sessionId, pane },
  }
}

export function cueHandoverTool(pi: ExtensionAPI): ToolDefinition<typeof parameters> {
  return {
    name: "cue-handover",
    label: "cue handover",
    description:
      "Hand the current task over to a successor session: saves the hand-off " +
      "as a trace in the task's context and, after the operator confirms, " +
      "opens a new pi session in a background tmux window with the task " +
      "active, the hand-off injected and the prompt submitted. Use only " +
      "when the operator asks for a hand-over.",
    parameters,
    async execute(toolCallId, args, _signal, _onUpdate, ctx) {
      const r = await handover(pi, ctx, args, toolCallId)
      return { content: [{ type: "text", text: r.text }], details: r.details }
    },
  }
}
