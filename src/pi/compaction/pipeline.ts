import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"
import { type BatchStatusReply, submitAndWait } from "../lib/supervisor-cli"
import { finalize } from "./finalize"
import { acquireLock, cacheRoot, COMPACTOR_TIMEOUT_SEC, lockPath } from "./lock"
import { BUNDLE_FILE, contextDir, prepare } from "./prepare"
import { parseProposal } from "./proposal"
import { type CompactionLimits, DEFAULT_LIMITS } from "./split"
import { parseMetadataField } from "../lib/store-fields"

const OPEN_STATUSES = new Set(["open", "wip"])

/**
 * Background compaction of one context's log: lock, prepare, compactor
 * agent, finalize, release. Runs as a detached process started by the
 * cue hook (see hook.ts); failure reasons go to stderr, which the hook
 * sends to the run's pipeline.log.
 */

export const AGENT = "compactor"
export const PROPOSAL_FILE = "response.md"

export interface AgentResult {
  ok: boolean
  /** Final message on success, failure reason otherwise. */
  text: string
}

export interface PipelineDeps {
  runAgent(prompt: string, cwd: string, address: string, runDir: string): Promise<AgentResult>
}

export interface PipelineArgs {
  store: string
  address: string
  runDir: string
  limits?: CompactionLimits
  /** Host cache root holding the locks. */
  root?: string
}

export type PipelineOutcome = "locked" | "nothing" | "compacted" | "failed"


/** Spec, plans and open tasks of a context, as absolute paths. */
export function contextFiles(dir: string): string[] {
  const md = (sub: string) => {
    try {
      return readdirSync(join(dir, sub))
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => join(dir, sub, f))
    } catch {
      return []
    }
  }
  const tasks = md("task").filter((p) => OPEN_STATUSES.has(parseMetadataField(readFileSync(p, "utf8"), "status") ?? "open"))
  return [...md("spec"), ...md("plan"), ...tasks]
}

export function agentPrompt(bundlePath: string, files: string[]): string {
  const list = files.length > 0 ? files.map((f) => `- ${f}`).join("\n") : "- (none)"
  return [
    `Compact the log described by this bundle: ${bundlePath}`,
    "",
    "Context files (spec, plans, open tasks):",
    list,
    "",
    "Reply with the proposal JSON only.",
  ].join("\n")
}

export async function runPipeline(args: PipelineArgs, deps: PipelineDeps): Promise<PipelineOutcome> {
  const limits = args.limits ?? DEFAULT_LIMITS
  const release = acquireLock(lockPath(args.root ?? cacheRoot(), args.address))
  if (!release) return "locked"
  const paths = { store: args.store, address: args.address }
  try {
    const bundle = prepare({ ...paths, runDir: args.runDir }, limits)
    if (!bundle) return "nothing"
    const fail = (reason: string): PipelineOutcome => {
      console.error(`compaction failed: ${reason}`)
      return "failed"
    }
    const prompt = agentPrompt(join(args.runDir, BUNDLE_FILE), contextFiles(contextDir(paths)))
    const agent = await deps.runAgent(prompt, contextDir(paths), args.address, args.runDir)
    if (!agent.ok) return fail(`agent: ${agent.text}`)
    writeFileSync(join(args.runDir, PROPOSAL_FILE), agent.text)
    const parsed = parseProposal(agent.text, {
      snapshot: bundle.snapshot.map((s) => s.file),
      head: bundle.split.head,
      maxSummaries: limits.maxSummaries,
    })
    if (!parsed.ok) return fail(`proposal: ${parsed.errors.join("; ")}`)
    const result = finalize(paths, bundle, parsed.proposal)
    if (!result.ok) return fail(`finalize: ${result.reason}`)
    return "compacted"
  } catch (err) {
    console.error(`compaction failed: ${(err as Error).message ?? String(err)}`)
    return "failed"
  } finally {
    release()
  }
}

/** Run the compactor through `cue-supervisor submit` and read its receipt. */
export async function supervisorAgent(
  prompt: string,
  cwd: string,
  address: string,
  runDir: string,
  submit: typeof submitAndWait = submitAndWait,
): Promise<AgentResult> {
  const spec = {
    label: "compaction",
    job: address,
    runs: [{ agent: AGENT, prompt, cwd, context: address, timeoutSec: COMPACTOR_TIMEOUT_SEC }],
  }
  const requestId = `compaction-${address.replaceAll("/", "__")}-${basename(runDir)}`
  let receipt: BatchStatusReply
  try {
    receipt = await submit(spec, requestId, { cwd })
  } catch (err) {
    return { ok: false, text: (err as Error).message }
  }
  const one = receipt.runs[0]
  if (!one) return { ok: false, text: `batch ${receipt.batchId} has no run` }
  const result = one.result
  if (!result) return { ok: false, text: `${one.state}: no result (run ${one.runId})` }
  if (result.outcome !== "succeeded") {
    return { ok: false, text: `${result.outcome}: ${result.error ?? "no error"} (run ${one.runId})` }
  }
  return { ok: true, text: result.text ?? "" }
}
