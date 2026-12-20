import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent"
import { execFileSync } from "node:child_process"
import { Type } from "typebox"
import type { BatchSpec, RunSpec } from "../../supervisor/spec"
import { parseStatusAddress } from "../commands/context-current"
import { currentContext } from "../lib/current-context"
import { type Roster, batchLabel, checkedPrompts, formatReceipt } from "../lib/delegate-helpers"
import { cancel, status, submitAndWait, submitDetached } from "../lib/supervisor-cli"
import {
  type DelegateTask,
  formatBackgroundSubmission,
  isTerminal,
  requestIdFor,
  resolveRun,
  toBatchReceipt,
} from "../lib/supervisor-client"
import { currentWorkdir } from "../lib/session-workdir"

/** The explicit context, else the session's active context, else an error. */
export function delegateContext(explicit: string | undefined, ctx: ExtensionContext): string {
  if (explicit) return explicit
  const fromSession = currentContext(ctx.sessionManager.getBranch())
  if (fromSession) return fromSession
  let fromCue: string | undefined
  try {
    fromCue = parseStatusAddress(
      execFileSync("cue", ["status", "--json"], { cwd: currentWorkdir(ctx), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
    )
  } catch {
    fromCue = undefined
  }
  if (fromCue) return fromCue
  throw new Error("delegate: no cue context; pass context or link the session to one")
}

export interface SupervisorDelegateArgs {
  prompt?: string
  tasks: Array<Omit<DelegateTask, "prompt"> & { prompt?: string }>
  context?: string
  background?: boolean
}

/** Run one delegate call through the cue-supervisor CLI (foreground or background). */
export async function executeSupervisorDelegate(
  toolCallId: string,
  args: SupervisorDelegateArgs,
  roster: Roster,
  signal: AbortSignal | undefined,
  ctx: ExtensionContext,
) {
  const context = delegateContext(args.context, ctx)
  const prompts = checkedPrompts(args.prompt ?? null, args.tasks.map((t) => t.prompt ?? null))
  const tasks: DelegateTask[] = args.tasks.map((task, i) => ({ ...task, prompt: prompts[i] }))
  const runs: RunSpec[] = tasks.map((task) => resolveRun(task, roster, context))
  const spec: BatchSpec = { label: asciiLabel(batchLabel(tasks)), runs }
  const agents = tasks.map((task) => task.agent)
  const requestId = requestIdFor(toolCallId)
  const cwd = currentWorkdir(ctx)
  if (args.background) {
    const { batchId, runIds } = await submitDetached(spec, requestId, cwd)
    return {
      content: [{ type: "text" as const, text: formatBackgroundSubmission(batchId, runIds, agents) }],
      details: { batch_id: batchId, run_ids: runIds },
    }
  }
  const started = Date.now()
  const reply = await submitAndWait(spec, requestId, { cwd, signal })
  const batch = toBatchReceipt(reply.batchId, agents, reply.runs ?? [], Date.now() - started)
  return { content: [{ type: "text" as const, text: formatReceipt(batch, roster) }], details: batch }
}

const statusParameters = Type.Object({
  action: Type.Union([Type.Literal("status"), Type.Literal("result"), Type.Literal("cancel")], {
    description: "status: run states; result: final responses; cancel: stop the batch or run.",
  }),
  batchId: Type.Optional(Type.String({ description: "Batch id returned by a background delegate call." })),
  runId: Type.Optional(Type.String({ description: "A single run id; use instead of batchId." })),
})

/** Inspect, collect or cancel supervisor batches started by delegate. */
export function delegateStatusTool() {
  const tool: ToolDefinition<typeof statusParameters> = {
    name: "delegate-status",
    label: "delegate-status",
    description:
      "Check on, collect results from, or cancel a delegate batch that was started with " +
      "background: true. Pass the batch id (or one run id) from the delegate reply.",
    parameters: statusParameters,
    async execute(_toolCallId, args) {
      const target = args.runId
        ? { kind: "run" as const, id: args.runId }
        : args.batchId
          ? { kind: "batch" as const, id: args.batchId }
          : null
      if (!target) throw new Error("delegate-status: pass batchId or runId")
      if (args.action === "cancel") {
        const report = await cancel(target.kind, target.id)
        return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }], details: report }
      }
      const runs = (await status(target.kind, target.id)).runs ?? []
      if (args.action === "status") {
        const text = runs.map((r) => `- ${r.runId}: ${r.state}${r.result ? ` (${r.result.outcome})` : ""}`).join("\n")
        return { content: [{ type: "text", text }], details: { runs } }
      }
      const done = runs.filter(isTerminal)
      const pending = runs.filter((r) => !isTerminal(r))
      const batch = toBatchReceipt(target.id, done.map((r) => agentOf(r.runId)), done, 0)
      const sections = [
        ...(done.length ? [formatReceipt(batch)] : []),
        ...(pending.length
          ? [`Still running, no result yet:\n${pending.map((r) => `- ${r.runId}: ${r.state}`).join("\n")}`]
          : []),
      ]
      return { content: [{ type: "text", text: sections.join("\n\n") }], details: { ...batch, pending: pending.map((r) => r.runId) } }
    },
  }
  return tool
}

function agentOf(runId: string): string {
  const match = /^\d{8}-\d{6}-[0-9a-f]+-(.+)-\d+$/.exec(runId)
  return match ? match[1] : "agent"
}

function asciiLabel(label: string): string {
  return label.replace(/\u2026/g, "...").replace(/[^\x20-\x7e]/g, "?").slice(0, 200)
}
