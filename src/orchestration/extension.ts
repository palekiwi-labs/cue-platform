import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { currentProject } from "../pi/lib/session-project"
import { formatEvents, formatSummary, RoleFollower } from "./coordinator"
import { natsSettings, openOrchestration, type Orchestration } from "./infra"
import { stateRoot, type LaunchConfig } from "./launch"
import { listRecords } from "./records"
import { sanitizeRole, type ThreadRecord, type TurnEndedEvent } from "./schema"
import { cancelTurn, createThread, listThreads, sendTurn, type ThreadOps, type ThreadReadOps } from "./threads"

export const THREAD_EVENTS_TYPE = "cue-thread-events"

const here = dirname(fileURLToPath(import.meta.url))

function which(name: string): string {
  try {
    return execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim()
  } catch {
    throw new Error(`${name} is not on PATH; thread turns need it`)
  }
}

export function launchConfig(env: NodeJS.ProcessEnv = process.env): LaunchConfig {
  const systemPromptPath = join(here, "..", "..", "nix", "agents", "thread.md")
  return {
    root: stateRoot(env),
    nats: natsSettings(env),
    piPath: env.CUE_THREAD_PI || which("pi"),
    piArgs: existsSync(systemPromptPath) ? ["--append-system-prompt", systemPromptPath] : [],
    hookCommand: env.CUE_THREAD_HOOK ? env.CUE_THREAD_HOOK.split(" ") : [which("cue-thread"), "turn-ended"],
    env,
  }
}

function roleFor(ctx: ExtensionContext): string | undefined {
  if (process.env.CUE_COORDINATOR_ROLE) return sanitizeRole(process.env.CUE_COORDINATOR_ROLE)
  const project = currentProject(ctx.sessionManager.getBranch())
  return project ? sanitizeRole(project) : undefined
}

function formatThread(r: ThreadRecord): string {
  const head = `${r.id}  ${r.state}  turns ${r.turns}  session ${r.session}  ${r.task}`
  const last = r.last ? `\n  last: ${r.last.outcome}${r.last.note ? `: ${r.last.note}` : ""}` : ""
  return `${head}\n  branch: ${r.branch}\n  worktree: ${r.cwd}${last}`
}

export function registerThreadOrchestration(pi: ExtensionAPI): void {
  let orch: Orchestration | undefined
  let opening: Promise<Orchestration> | undefined
  let follower: RoleFollower | undefined
  let following: Promise<string> | undefined
  let tasks = new Map<string, string>()

  const open = async (): Promise<Orchestration> => {
    if (orch) return orch
    opening ??= openOrchestration(natsSettings(), "pi coordinator").then((o) => (orch = o)).finally(() => (opening = undefined))
    return opening
  }

  const ops = async (): Promise<ThreadOps> => ({ orch: await open(), config: launchConfig() })
  const readOps = async (): Promise<ThreadReadOps> => ({ orch: await open() })

  const deliver = async (events: TurnEndedEvent[]) => {
    const o = await open()
    for (const r of await listRecords(o.kv)) tasks.set(r.id, r.task)
    pi.sendMessage(
      { customType: THREAD_EVENTS_TYPE, content: formatEvents(events, tasks), display: true, details: { events } },
      { triggerTurn: true, deliverAs: "followUp" },
    )
  }

  const switchFollower = async (role: string): Promise<string> => {
    await follower?.stop()
    follower = undefined
    const next = new RoleFollower(await open(), role, deliver)
    await next.start()
    follower = next
    return role
  }

  const follow = async (ctx: ExtensionContext): Promise<string> => {
    const role = roleFor(ctx)
    if (!role) throw new Error("this session is not a coordinator: it has no project")
    if (follower?.role === role) return role
    following ??= switchFollower(role).finally(() => (following = undefined))
    return following
  }

  pi.on("session_start", async (event, ctx) => {
    if (!roleFor(ctx)) return
    try {
      const role = await follow(ctx)
      if (event.reason !== "startup" && event.reason !== "new" && event.reason !== "resume") return
      const summary = formatSummary(await listThreads(await readOps(), role))
      if (summary) pi.sendMessage({ customType: THREAD_EVENTS_TYPE, content: summary, display: true }, { deliverAs: "nextTurn" })
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`thread orchestration: ${(error as Error).message}`, "warning")
    }
  })

  pi.on("before_agent_start", async (_event, ctx) => {
    if (!roleFor(ctx) || follower?.role === roleFor(ctx)) return
    await follow(ctx).catch(() => undefined)
  })

  pi.on("session_shutdown", async () => {
    await follower?.stop()
    follower = undefined
    await orch?.close().catch(() => undefined)
    orch = undefined
  })

  const textResult = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} })

  pi.registerTool({
    name: "thread_start",
    label: "thread start",
    description:
      "Start the thread of a task: a persistent headless pi session working on the " +
      "task in an existing git worktree, running its first turn now as a systemd " +
      "unit. A task has one thread; a second start is refused. When the turn ends, " +
      "this session receives a message with the outcome; do not poll.",
    parameters: Type.Object({
      task: Type.String({ description: "Canonical task address <org>/<repo>/<context>/task/<name>.md." }),
      worktree: Type.String({ description: "Root of an existing git worktree, created with cue-worktree add." }),
      prompt: Type.Optional(Type.String({ description: "Extra instructions appended to the prompt built from the task." })),
      timeoutSec: Type.Optional(Type.Integer({ minimum: 1, description: "Runtime limit of the turn. Default 3600." })),
    }),
    async execute(_id, args, _signal, _update, ctx) {
      const role = await follow(ctx)
      const { record, runId } = await createThread(await ops(), {
        role,
        task: args.task,
        worktree: args.worktree,
        prompt: args.prompt,
        timeoutSec: args.timeoutSec,
      })
      tasks.set(record.id, record.task)
      return textResult(`Thread ${record.id} started (run ${runId}) on branch ${record.branch} in ${record.cwd}.`)
    },
  })

  pi.registerTool({
    name: "thread_send",
    label: "thread send",
    description: "Run the next turn of an idle thread with a message: an answer, a correction or the next step.",
    parameters: Type.Object({
      thread: Type.String({ description: "Thread id." }),
      prompt: Type.String({ description: "Message for the next turn." }),
      fresh: Type.Optional(
        Type.Boolean({ description: "Start a new session: the prompt built from the task, with this message appended." }),
      ),
      timeoutSec: Type.Optional(Type.Integer({ minimum: 1, description: "Runtime limit of the turn. Default 3600." })),
    }),
    async execute(_id, args, _signal, _update, ctx) {
      await follow(ctx)
      const { runId } = await sendTurn(await ops(), args.thread, args.prompt, { timeoutSec: args.timeoutSec, fresh: args.fresh })
      return textResult(`Thread ${args.thread}: turn ${runId} started.`)
    },
  })

  pi.registerTool({
    name: "thread_cancel",
    label: "thread cancel",
    description: "Stop the running turn of a thread. A turn-ended message with outcome cancelled follows.",
    parameters: Type.Object({ thread: Type.String({ description: "Thread id." }) }),
    async execute(_id, args) {
      return textResult(await cancelTurn(await readOps(), args.thread))
    },
  })

  pi.registerTool({
    name: "thread_list",
    label: "thread list",
    description: "List this coordinator's threads with task, branch, worktree, state and last outcome.",
    parameters: Type.Object({}),
    async execute(_id, _args, _signal, _update, ctx) {
      const role = roleFor(ctx)
      if (!role) return textResult("This session is not a coordinator: it has no project.")
      const records = await listThreads(await readOps(), role)
      return textResult(records.length ? records.map(formatThread).join("\n") : "No threads.")
    },
  })
}
