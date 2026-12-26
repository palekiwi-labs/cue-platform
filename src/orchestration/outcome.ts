import type { Outcome } from "./schema"

export interface ExitEvidence {
  serviceResult: string
  exitCode: string
  exitStatus: string
}

export type ReportRead =
  | { kind: "missing" }
  | { kind: "invalid"; reason: string }
  | { kind: "ok"; status: "done" | "blocked" | "waiting"; note: string }

const REPORT_STATUSES = ["done", "blocked", "waiting"]

export function parseReport(text: string | null): ReportRead {
  if (text === null) return { kind: "missing" }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { kind: "invalid", reason: "report is not JSON" }
  }
  const { status, note } = (value ?? {}) as Record<string, unknown>
  if (typeof status !== "string" || !REPORT_STATUSES.includes(status)) {
    return { kind: "invalid", reason: "report has no valid status" }
  }
  if (note !== undefined && typeof note !== "string") return { kind: "invalid", reason: "report note is not a string" }
  return { kind: "ok", status: status as "done" | "blocked" | "waiting", note: (note as string | undefined) ?? "" }
}

function exitDescription(evidence: ExitEvidence): string {
  return `service result ${evidence.serviceResult || "?"}, ${evidence.exitCode || "?"} ${evidence.exitStatus || "?"}`
}

// systemd reserves exit statuses 200-243 for failures while setting up the
// process (chdir, exec, credentials), before the command itself runs.
function failedToStart(evidence: ExitEvidence): boolean {
  if (evidence.exitCode !== "exited") return false
  const status = Number(evidence.exitStatus)
  return Number.isInteger(status) && status >= 200 && status <= 243
}

/**
 * The single interpretation of how a turn ended. Precedence: cancel intent,
 * timeout, failure to exec, non-zero or signalled exit, then the report.
 */
export function deriveOutcome(
  evidence: ExitEvidence,
  report: ReportRead,
  cancelRequested: boolean,
): { outcome: Outcome; note: string } {
  if (cancelRequested) return { outcome: "cancelled", note: "cancelled by the coordinator" }
  if (evidence.serviceResult === "timeout") return { outcome: "timed_out", note: "runtime limit reached" }
  if (failedToStart(evidence)) return { outcome: "failed_to_start", note: exitDescription(evidence) }
  const clean = evidence.serviceResult === "success" && evidence.exitCode === "exited" && evidence.exitStatus === "0"
  if (!clean) return { outcome: "crashed", note: exitDescription(evidence) }
  if (report.kind === "missing") return { outcome: "no_report", note: "turn exited without a report" }
  if (report.kind === "invalid") return { outcome: "no_report", note: report.reason }
  return { outcome: report.status, note: report.note }
}
