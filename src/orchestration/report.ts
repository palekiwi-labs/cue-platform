import { execFileSync } from "node:child_process"
import { writeFileSync, renameSync } from "node:fs"

export const REPORT_STATUSES = ["done", "waiting", "blocked"] as const
export type ReportStatus = (typeof REPORT_STATUSES)[number]

export interface TurnReport {
  status: ReportStatus
  summary: string
  questions: string[]
  blockers: string[]
}

export interface TurnFacts {
  head: string | null
  commits: string[]
  dirty: boolean | null
  artifacts: string[]
}

export const MAX_COMMITS = 50
export const MAX_ARTIFACTS = 50
const COMMAND_TIMEOUT_MS = 5_000

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.trim() !== "")
}

/** Validates a report written by the model; returns the reason it is invalid. */
export function validateReport(value: unknown): TurnReport | string {
  const { status, summary, questions = [], blockers = [] } = (value ?? {}) as Record<string, unknown>
  if (typeof status !== "string" || !(REPORT_STATUSES as readonly string[]).includes(status)) {
    return "report has no valid status"
  }
  if (typeof summary !== "string" || !summary.trim()) return "report has no summary"
  if (!isStringArray(questions)) return "report questions are not a list of non-empty strings"
  if (!isStringArray(blockers)) return "report blockers are not a list of non-empty strings"
  if (status === "waiting" && questions.length === 0) return "a waiting report needs at least one question"
  if (status === "blocked" && blockers.length === 0) return "a blocked report needs at least one blocker"
  return { status: status as ReportStatus, summary, questions, blockers }
}

export function writeReport(path: string, report: TurnReport, reportedAt: number): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify({ ...report, reportedAt }))
  renameSync(tmp, path)
}

export type Run = (cmd: string, args: string[], cwd: string) => string

const run: Run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: COMMAND_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] })

function attempt<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export function headOf(cwd: string, exec: Run = run): string | undefined {
  return attempt(() => exec("git", ["rev-parse", "HEAD"], cwd).trim() || undefined, undefined)
}

export function taskContext(task: string): string {
  return task.split("/").slice(0, 3).join("/")
}

interface Listed {
  address: string
  frontmatter?: { created_at?: number; updated_at?: number }
}

/**
 * What a turn changed, read from the worktree and the store rather than
 * from the model: commits since `startHead`, uncommitted changes, and the
 * artifacts of the task's context written since `startedAt` (ms). Each
 * lookup that fails is left empty instead of failing the turn.
 */
export function collectFacts(
  input: { cwd: string; task: string; startHead?: string; startedAt: number },
  exec: Run = run,
): TurnFacts {
  const head = headOf(input.cwd, exec) ?? null
  const commits =
    head && input.startHead && head !== input.startHead
      ? attempt(
          () =>
            exec("git", ["log", `--max-count=${MAX_COMMITS}`, "--format=%h %s", `${input.startHead}..${head}`], input.cwd)
              .split("\n")
              .filter(Boolean),
          [],
        )
      : []
  const dirty = attempt<boolean | null>(() => exec("git", ["status", "--porcelain"], input.cwd).trim() !== "", null)
  const sinceSec = Math.floor(input.startedAt / 1000)
  const artifacts = attempt(() => {
    const listed = JSON.parse(
      exec("cue", ["list", "--context", taskContext(input.task), "--json", "--frontmatter"], input.cwd),
    ) as Listed[]
    return listed
      .filter((a) => (a.frontmatter?.updated_at ?? a.frontmatter?.created_at ?? 0) >= sinceSec)
      .map((a) => a.address)
      .slice(0, MAX_ARTIFACTS)
  }, [])
  return { head, commits, dirty, artifacts }
}
