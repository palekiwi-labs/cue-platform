import { execFile } from "node:child_process"

/** Actor recorded on store events for changes the operator makes from a pi UI. */
export const OPERATOR_ACTOR = "operator"

/** Task statuses in the order the status picker offers them. */
export const STATUSES = ["open", "in-progress", "complete", "closed"] as const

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
export async function updateStatus(
  cwd: string,
  address: string,
  status: string,
  run: CueRunner = runAsOperator,
): Promise<MutationResult> {
  const r = await run(cwd, ["update", address, "--status", status, "--json"])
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
  return r.changes.map((c) => `${c.field}: ${c.old ?? "(none)"} -> ${c.new ?? "(none)"}`).join(", ")
}
