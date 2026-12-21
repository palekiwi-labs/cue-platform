import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"

type Exec = Pick<ExtensionAPI, "exec">

/**
 * Recency blocks for context orientation: how long this context has been
 * quiet and how much its children (grandchildren rolled up) logged
 * meanwhile. Everything is derived from the logs; children never write
 * into this context. "Last activity" is the newest log entry.
 */

export interface ChildRow {
  address: string
  logs: number
}

interface LogEntry {
  timestamp: number
}

const NS_PER_MS = 1_000_000

/** Relative age, coarsest unit that is at least one. */
export function formatAge(thenMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.floor((nowMs - thenMs) / 60_000))
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const unit = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"} ago`
  if (days > 0) return unit(days, "day")
  if (hours > 0) return unit(hours, "hour")
  if (minutes > 0) return unit(minutes, "minute")
  return "just now"
}

export function renderLastActivity(
  lastMs: number | undefined,
  nowMs: number,
): string {
  if (lastMs === undefined) return "Last activity: none (no log entries)"
  return `Last activity: ${formatAge(lastMs, nowMs)}`
}

/**
 * Whitespace-aligned table, one row per child, zero rows included so the
 * list of children stays complete. The hint follows only when some child
 * has activity.
 */
export function renderChildrenTable(rows: ChildRow[]): string {
  if (rows.length === 0) return ""
  const header: [string, string] = ["child", "logs"]
  const cells = rows.map((r) => [r.address, String(r.logs)] as const)
  const w0 = Math.max(header[0].length, ...cells.map((c) => c[0].length))
  const w1 = Math.max(header[1].length, ...cells.map((c) => c[1].length))
  const line = (a: string, b: string) => `${a.padEnd(w0)}  ${b.padStart(w1)}`
  const table = [line(...header), ...cells.map((c) => line(c[0], c[1]))].join(
    "\n",
  )
  const block = `<children since-last-activity>\n${table}\n</children>`
  const active = rows.some((r) => r.logs > 0)
  if (!active) return block
  return (
    `${block}\n` +
    "Children above have logged work since this context's last activity;\n" +
    "check their logs before answering about recent progress."
  )
}

async function execJson<T>(
  pi: Exec,
  cwd: string,
  args: string[],
): Promise<T | undefined> {
  try {
    const r = await pi.exec("cue", args, { cwd })
    if (r.code !== 0) return undefined
    return JSON.parse(r.stdout || "null") as T
  } catch {
    return undefined
  }
}

async function listChildren(
  pi: Exec,
  cwd: string,
  address: string,
): Promise<string[]> {
  try {
    const r = await pi.exec(
      "cue",
      ["context", "list", "--no-root", "--scope", "store", "--filter", `parent=${address}`],
      { cwd },
    )
    if (r.code !== 0) return []
    return r.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "")
  } catch {
    return []
  }
}

/** Every descendant of `address`, guarding against parent cycles. */
async function descendants(
  pi: Exec,
  cwd: string,
  address: string,
  seen: Set<string>,
): Promise<string[]> {
  const kids = (await listChildren(pi, cwd, address)).filter(
    (k) => !seen.has(k),
  )
  kids.forEach((k) => seen.add(k))
  const nested = await Promise.all(
    kids.map((k) => descendants(pi, cwd, k, seen)),
  )
  return [...kids, ...nested.flat()]
}

async function logTimestampsMs(
  pi: Exec,
  cwd: string,
  address: string,
): Promise<number[]> {
  const entries = await execJson<LogEntry[]>(pi, cwd, [
    "log",
    "list",
    "--context",
    address,
  ])
  return (entries ?? []).map((e) => Math.floor(e.timestamp / NS_PER_MS))
}

async function logsSince(
  pi: Exec,
  cwd: string,
  address: string,
  sinceMs: number | undefined,
): Promise<number> {
  const logs = await logTimestampsMs(pi, cwd, address)
  return logs.filter((t) => sinceMs === undefined || t > sinceMs).length
}

async function childRow(
  pi: Exec,
  cwd: string,
  child: string,
  sinceMs: number | undefined,
  seen: Set<string>,
): Promise<ChildRow> {
  const nodes = [child, ...(await descendants(pi, cwd, child, seen))]
  const counts = await Promise.all(
    nodes.map((n) => logsSince(pi, cwd, n, sinceMs)),
  )
  return { address: child, logs: counts.reduce((s, c) => s + c, 0) }
}

/**
 * Gather the recency section for `address`: the last-activity line
 * followed by the children table. Failures degrade to omission.
 */
export async function contextRecency(
  pi: Exec,
  cwd: string,
  address: string,
  nowMs = Date.now(),
): Promise<string> {
  const [own, children] = await Promise.all([
    logTimestampsMs(pi, cwd, address),
    listChildren(pi, cwd, address),
  ])
  const lastMs = own.length > 0 ? Math.max(...own) : undefined
  const seen = new Set<string>([address, ...children])
  const rows = await Promise.all(
    children.map((c) => childRow(pi, cwd, c, lastMs, seen)),
  )
  return [renderLastActivity(lastMs, nowMs), renderChildrenTable(rows)]
    .filter((s) => s !== "")
    .join("\n\n")
}
