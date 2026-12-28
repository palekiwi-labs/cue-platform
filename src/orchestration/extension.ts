import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { Type } from "typebox"
import { currentProject } from "../pi/lib/session-project"
import { formatEvents, formatSummary, sessionFilters, SessionFollowController } from "./coordinator"
import { natsSettings, openOrchestration, type Orchestration } from "./infra"
import { stateRoot, type LaunchConfig } from "./launch"
import { readRecord } from "./records"
import { REPORT_STATUSES, validateReport, writeReport } from "./report"
import { isTaskAddress, sanitizeToken, taskFilter, threadIdFor, type ThreadRecord } from "./schema"
import { cancelTurn, createThread, endIfVanished, listThreads, sendTurn, type ThreadOps, type ThreadReadOps } from "./threads"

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
  if (process.env.CUE_COORDINATOR_ROLE) return sanitizeToken(process.env.CUE_COORDINATOR_ROLE)
  const project = currentProject(ctx.sessionManager.getBranch())
  return project ? sanitizeToken(project) : undefined
}

function formatThread(r: ThreadRecord, followed: boolean): string {
  const head = `${followed ? "* " : ""}${r.id}  ${r.state}  turns ${r.turns}  session ${r.session}  ${r.task}`
  const last = r.last ? `\n  last: ${r.last.outcome}${r.last.note ? `: ${r.last.note}` : ""}` : ""
  return `${head}\n  branch: ${r.branch}\n  worktree: ${r.cwd}${last}`
}

function sessionIdFor(ctx: ExtensionContext): string {
  if (!ctx.sessionManager.getSessionFile()) {
    throw new Error("this session is ephemeral: a thread subscription needs a session that can be resumed")
  }
  return ctx.sessionManager.getSessionId()
}

export function registerThreadReport(pi: ExtensionAPI, reportPath: string): void {
  pi.registerTool({
    name: "thread_report",
    label: "thread report",
    description:
      "End this thread turn with its report. Call it alone, as the last call of the turn: " +
      "the turn ends with it. Commits, worktree state and cue artifacts of the turn are " +
      "collected automatically; do not list them.",
    parameters: Type.Object({
      status: Type.Union(REPORT_STATUSES.map((s) => Type.Literal(s)), {
        description: "done: the task is complete; waiting: you need an answer or decision; blocked: you cannot continue.",
      }),
      summary: Type.String({ description: "What this turn did and where it leaves the task." }),
      questions: Type.Optional(Type.Array(Type.String(), { description: "Questions for the coordinator; required when waiting." })),
      blockers: Type.Optional(Type.Array(Type.String(), { description: "What stops the work; required when blocked." })),
    }),
    async execute(_id, args) {
      const report = validateReport(args)
      if (typeof report === "string") throw new Error(report)
      writeReport(reportPath, report, Date.now())
      return { content: [{ type: "text" as const, text: `Reported ${report.status}.` }], details: {}, terminate: true }
    },
  })
}

export function registerThreadOrchestration(pi: ExtensionAPI): void {
  // Thread turns report through this tool and register nothing else.
  if (process.env.CUE_REPORT_PATH) registerThreadReport(pi, process.env.CUE_REPORT_PATH)
  // Thread turns are pi sessions too; they must never take events.
  if (process.env.CUE_THREAD_ID) return

  let orch: Orchestration | undefined
  let opening: Promise<Orchestration> | undefined

  const open = async (): Promise<Orchestration> => {
    if (orch) return orch
    opening ??= openOrchestration(natsSettings(), "pi coordinator").then((o) => (orch = o)).finally(() => (opening = undefined))
    return opening
  }

  const ops = async (): Promise<ThreadOps> => ({ orch: await open(), config: launchConfig() })
  const readOps = async (): Promise<ThreadReadOps> => ({ orch: await open() })

  const following = new SessionFollowController(open, (events) => {
    pi.sendMessage(
      { customType: THREAD_EVENTS_TYPE, content: formatEvents(events), display: true, details: { events } },
      { triggerTurn: true, deliverAs: "followUp" },
    )
  })

  pi.on("session_start", async (_event, ctx) => {
    try {
      const filters = await following.switchTo(ctx.sessionManager.getSessionId())
      if (!filters?.length) return
      const records = await listThreads(await readOps())
      const summary = formatSummary(records.filter((r) => filters.includes(taskFilter(r.task))))
      if (summary) pi.sendMessage({ customType: THREAD_EVENTS_TYPE, content: summary, display: true }, { deliverAs: "nextTurn" })
    } catch (error) {
      if (ctx.hasUI) ctx.ui.notify(`thread orchestration: ${(error as Error).message}`, "warning")
    }
  })

  pi.on("session_shutdown", async () => {
    await following.stop()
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
      "unit. A task has one thread; a second start is refused. This session is " +
      "subscribed to the task: when a turn ends it receives a message with the " +
      "outcome; do not poll.",
    parameters: Type.Object({
      task: Type.String({ description: "Canonical task address <org>/<repo>/<context>/task/<name>.md." }),
      worktree: Type.String({ description: "Root of an existing git worktree, created with cue-worktree add." }),
      prompt: Type.Optional(Type.String({ description: "Extra instructions appended to the prompt built from the task." })),
      timeoutSec: Type.Optional(Type.Integer({ minimum: 1, description: "Runtime limit of the turn. Default 3600." })),
    }),
    async execute(_id, args, _signal, _update, ctx) {
      const role = roleFor(ctx)
      if (!role) throw new Error("this session is not a coordinator: it has no project")
      if (!isTaskAddress(args.task)) throw new Error(`not a task address: ${args.task}`)
      const sessionId = sessionIdFor(ctx)
      const added = await following.subscribe(sessionId, args.task)
      try {
        const { record, runId } = await createThread(await ops(), {
          role,
          task: args.task,
          worktree: args.worktree,
          prompt: args.prompt,
          timeoutSec: args.timeoutSec,
        })
        return textResult(`Thread ${record.id} started (run ${runId}) on branch ${record.branch} in ${record.cwd}.`)
      } catch (error) {
        if (added) await following.unsubscribe(sessionId, args.task).catch(() => undefined)
        throw error
      }
    },
  })

  pi.registerTool({
    name: "thread_send",
    label: "thread send",
    description: "Run the next turn of an idle thread with a message: an answer, a correction or the next step.",
    parameters: Type.Object({
      thread: Type.String({ description: "Thread id." }),
      prompt: Type.String({ description: "Message for the next turn." }),
      newSession: Type.Optional(
        Type.Boolean({ description: "Start a new session: the prompt built from the task, with this message appended." }),
      ),
      timeoutSec: Type.Optional(Type.Integer({ minimum: 1, description: "Runtime limit of the turn. Default 3600." })),
    }),
    async execute(_id, args) {
      const { runId } = await sendTurn(await ops(), args.thread, args.prompt, { timeoutSec: args.timeoutSec, newSession: args.newSession })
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
    name: "thread_subscribe",
    label: "thread subscribe",
    description:
      "Follow a task's thread from this session: every turn that ends afterwards " +
      "wakes this session with its outcome. Returns the thread's current state and last outcome.",
    parameters: Type.Object({ task: Type.String({ description: "Canonical task address." }) }),
    async execute(_id, args, _signal, _update, ctx) {
      if (!isTaskAddress(args.task)) throw new Error(`not a task address: ${args.task}`)
      await following.subscribe(sessionIdFor(ctx), args.task)
      const kv = (await open()).kv
      const stored = await readRecord(kv, threadIdFor(args.task))
      if (!stored) return textResult(`Subscribed to ${args.task}; it has no thread yet.`)
      const vanishedEvent = await endIfVanished(await readOps(), stored.record)
      const record = (await readRecord(kv, stored.record.id))?.record ?? stored.record
      // The outcome shown in this result must not arrive again as an event.
      if (record.last) following.current?.markDelivered(record.last.runId)
      if (vanishedEvent) following.current?.markDelivered(vanishedEvent.runId)
      return textResult(`Subscribed to ${args.task}.\n${formatThread(record, true)}`)
    },
  })

  pi.registerTool({
    name: "thread_unsubscribe",
    label: "thread unsubscribe",
    description: "Stop following a task's thread from this session.",
    parameters: Type.Object({ task: Type.String({ description: "Canonical task address." }) }),
    async execute(_id, args, _signal, _update, ctx) {
      if (!isTaskAddress(args.task)) throw new Error(`not a task address: ${args.task}`)
      const rest = await following.unsubscribe(sessionIdFor(ctx), args.task)
      return textResult(`Unsubscribed from ${args.task}; following ${rest?.length ?? 0} task(s).`)
    },
  })

  pi.registerTool({
    name: "thread_list",
    label: "thread list",
    description:
      "List threads with task, branch, worktree, state and last outcome; those this " +
      "session follows are marked. A session with a project lists the project's threads.",
    parameters: Type.Object({}),
    async execute(_id, _args, _signal, _update, ctx) {
      const filters = (await sessionFilters(await open(), ctx.sessionManager.getSessionId())) ?? []
      const records = await listThreads(await readOps(), roleFor(ctx))
      return textResult(
        records.length ? records.map((r) => formatThread(r, filters.includes(taskFilter(r.task)))).join("\n") : "No threads.",
      )
    },
  })
}
