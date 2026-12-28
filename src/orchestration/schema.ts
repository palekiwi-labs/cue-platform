import { createHash } from "node:crypto"
import type { TurnFacts, TurnReport } from "./report"

export const THREAD_BUCKET = "cue_threads"
export const TURN_STREAM = "CUE_THREAD_TURNS"
export const THREAD_SUBJECT_ROOT = "cue.thread.v1"
// Subject token of turn-ended events; the event type is "turn.ended".
export const TURN_ENDED = "turn_ended"

export const OUTCOMES = [
  "done",
  "blocked",
  "waiting",
  "no_report",
  "crashed",
  "timed_out",
  "cancelled",
  "failed_to_start",
  "vanished",
] as const

export type Outcome = (typeof OUTCOMES)[number]

export interface TurnSummary {
  runId: string
  session: number
  outcome: Outcome
  note: string
  endedAt: number
  report?: TurnReport
  facts?: TurnFacts
}

export interface ThreadRecord {
  v: 2
  id: string
  role: string
  task: string
  cwd: string
  branch: string
  session: number
  state: "idle" | "running"
  turns: number
  createdAt: number
  updatedAt: number
  run?: {
    runId: string
    unit: string
    startedAt: number
    timeoutSec: number
    startHead?: string
    cancelRequested?: boolean
  }
  last?: TurnSummary
}

export interface TurnEndedEvent {
  v: 1
  type: "turn.ended"
  role: string
  task: string
  threadId: string
  runId: string
  session: number
  outcome: Outcome
  note: string
  endedAt: number
  evidence: { serviceResult: string; exitCode: string; exitStatus: string } | null
  report?: TurnReport
  facts?: TurnFacts
}

const TOKEN = /^[A-Za-z0-9_-]+$/

export function isToken(value: string): boolean {
  return TOKEN.test(value)
}

export function sanitizeToken(project: string): string {
  return project.replace(/[^A-Za-z0-9_-]+/g, "_")
}

function base64urlToken(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url")
}

/** Subject prefix of one task: base64url tokens, since addresses may contain dots. */
export function taskSubjectPrefix(task: string): string {
  // <org>/<repo>/<context>/task/<name>.md: the name is everything after the type segment.
  const name = task.split("/").slice(4).join("/").replace(/\.md$/, "")
  return `${THREAD_SUBJECT_ROOT}.${base64urlToken(taskContext(task))}.${base64urlToken(name)}`
}

export function turnSubject(task: string): string {
  return `${taskSubjectPrefix(task)}.${TURN_ENDED}`
}

export function taskFilter(task: string): string {
  return `${taskSubjectPrefix(task)}.*`
}

export function sessionConsumerName(sessionId: string): string {
  return `sess_${sanitizeToken(sessionId)}`
}

export function unitName(threadId: string, runId: string): string {
  return `cue-thread-${threadId}-${runId}.service`
}

const TASK_ADDRESS = /^[^/\s]+\/[^/\s]+\/[^/\s]+\/task\/[^\s]+\.md$/

export function isTaskAddress(value: string): boolean {
  return TASK_ADDRESS.test(value)
}

export function taskContext(task: string): string {
  return task.split("/").slice(0, 3).join("/")
}

/** Derives the thread id from the task alone, so the bucket holds one thread per task across coordinators. */
export function threadIdFor(task: string): string {
  return createHash("sha256").update(task).digest("hex").slice(0, 16)
}

export function sessionId(threadId: string, session: number): string {
  return `${threadId}-s${session}`
}

export function threadKey(threadId: string): string {
  return threadId
}
