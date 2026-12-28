import { execFile } from "node:child_process"

/** Actor recorded on store events for changes the operator makes from a pi UI. */
export const OPERATOR_ACTOR = "operator"

/** Task statuses in the order the status picker offers them. */
export const STATUSES = ["open", "in-progress", "complete", "closed"] as const

/** Task priorities in the order the priority picker offers them. */
export const PRIORITIES = ["critical", "high", "normal", "low"] as const

/** Metadata keys the pi pickers set. */
export type PickedField = "status" | "priority"

/** One changed frontmatter field, as `cue update --json` reports it. */
export interface FieldChange {
  field: string
  old: unknown
  new: unknown
}

/** Outcome of a mutation: the changes cue applied, or cue's error text. */
export type MutationResult = { changes: FieldChange[] } | { error: string }

/** Runs `cue <args>` in cwd as the operator; resolves to exit code and output. */
export type CueRunner = (cwd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

const runAsOperator: CueRunner = (cwd, args) => {
  const env: NodeJS.ProcessEnv = { ...process.env, CUE_ACTOR: OPERATOR_ACTOR }
  delete env.CUE_TOOL_CALL_ID
  return new Promise((resolve) => {
    execFile("cue", args, { cwd, env }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0
      resolve({ code, stdout, stderr: stderr || (error && code !== 0 ? error.message : "") })
    })
  })
}

/** Set the status of a task, plan or note through `cue update`, as the operator. */
export function updateStatus(
  cwd: string,
  address: string,
  status: string,
  run: CueRunner = runAsOperator,
): Promise<MutationResult> {
  return updateField(cwd, address, "status", status, run)
}

/** Set the priority of a task through `cue update`, as the operator. */
export function updatePriority(
  cwd: string,
  address: string,
  priority: string,
  run: CueRunner = runAsOperator,
): Promise<MutationResult> {
  return updateField(cwd, address, "priority", priority, run)
}

/** Set one picked field of an artifact through `cue update`, as the operator. */
export async function updateField(
  cwd: string,
  address: string,
  field: PickedField,
  value: string,
  run: CueRunner = runAsOperator,
): Promise<MutationResult> {
  const allowed: readonly string[] = field === "status" ? STATUSES : PRIORITIES
  if (!allowed.includes(value)) return { error: `invalid ${field} '${value}': expected one of ${allowed.join(", ")}` }
  const r = await run(cwd, ["update", address, "--set", `${field}=${value}`, "--json"])
  if (r.code !== 0) return { error: (r.stderr.trim() || r.stdout.trim() || `exit code ${r.code}`).replace(/^Error:\s*/, "") }
  try {
    const parsed = JSON.parse(r.stdout) as { changes?: FieldChange[] }
    return { changes: parsed.changes ?? [] }
  } catch {
    return { changes: [] }
  }
}

/** One-line summary of a mutation result for a flash message. */
export function describeResult(r: MutationResult): string {
  if ("error" in r) return `could not update: ${r.error.split("\n")[0]}`
  if (r.changes.length === 0) return "unchanged"
  return r.changes.map((c) => `${c.field.replace(/^metadata\./, "")}: ${c.old ?? "(none)"} -> ${c.new ?? "(none)"}`).join(", ")
}
