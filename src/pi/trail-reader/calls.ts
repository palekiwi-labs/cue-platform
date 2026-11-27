interface ContentPart {
  type: string
  text?: string
  id?: string
  name?: string
  arguments?: unknown
}

interface TrailMessage {
  role: string
  content?: string | ContentPart[]
  timestamp?: number
  toolCallId?: string
  isError?: boolean
  durationMs?: number
}

interface BranchEntry {
  type: string
  id?: string
  message?: TrailMessage
}

/** One tool call of a turn, paired with its result when there is one. */
export interface TrailCall {
  id: string
  name: string
  args: Record<string, unknown>
  /** Text of the result; undefined while the call has no result. */
  output?: string
  isError: boolean
  durationMs?: number
}

/** One user turn of a session branch with its tool calls. */
export interface TrailTurn {
  key: string
  calls: TrailCall[]
  latest: boolean
}

function resultText(message: TrailMessage): string {
  const { content } = message
  if (typeof content === "string") return content
  return (content ?? [])
    .map((p) => (p.type === "text" && typeof p.text === "string" ? p.text : p.type === "image" ? "[image]" : ""))
    .filter((t) => t !== "")
    .join("\n")
}

/** Every user turn of the branch, oldest first, each with its tool calls in call order. */
export function trailTurns(branch: readonly BranchEntry[]): TrailTurn[] {
  const turns: { key: string; calls: TrailCall[] }[] = []
  const byId = new Map<string, TrailCall>()
  branch.forEach((entry, at) => {
    const message = entry.type === "message" ? entry.message : undefined
    if (!message) return
    if (message.role === "user") {
      const key = entry.id ?? (message.timestamp !== undefined ? `t${message.timestamp}` : `#${at}`)
      turns.push({ key, calls: [] })
    } else if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part.type !== "toolCall") continue
        const args = part.arguments && typeof part.arguments === "object" ? (part.arguments as Record<string, unknown>) : {}
        const call: TrailCall = { id: part.id ?? `#${at}`, name: part.name ?? "?", args, isError: false }
        turns.at(-1)?.calls.push(call)
        byId.set(call.id, call)
      }
    } else if (message.role === "toolResult" && message.toolCallId) {
      const call = byId.get(message.toolCallId)
      if (!call) return
      call.output = resultText(message)
      call.isError = message.isError === true
      call.durationMs = message.durationMs
    }
  })
  return turns.map((t, i) => ({ key: t.key, calls: t.calls, latest: i === turns.length - 1 }))
}

const COMMAND_KEYS = ["command", "path", "query", "address", "url"]

/** The text that best stands for what the call did: a shell command, a path, else the arguments as JSON. */
export function commandText(call: TrailCall): string {
  for (const key of COMMAND_KEYS) {
    const value = call.args[key]
    if (typeof value === "string" && value !== "") return value
  }
  return JSON.stringify(call.args, null, 2)
}

/** One-line summary of the call for the list. */
export function summary(call: TrailCall): string {
  const text = COMMAND_KEYS.some((k) => typeof call.args[k] === "string") ? commandText(call) : compactArgs(call.args)
  return text.replace(/\s+/g, " ").trim()
}

const FILE_TOOLS = new Set(["read", "edit", "write"])

function firstProgram(command: string): string {
  for (const segment of command.split(/&&|\|\||;|\n/)) {
    const words = segment.trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w))
    const word = words[0]
    if (!word || word === "cd" || word === "export") continue
    return word.split("/").at(-1)!
  }
  return ""
}

/** Kind of action the call performed: git, cue, files, delegate, shell, else the tool name. */
export function category(call: TrailCall): string {
  if (call.name.startsWith("cue-") || call.name === "save-branch-diff") return "cue"
  if (FILE_TOOLS.has(call.name)) return "files"
  if (call.name.startsWith("delegate")) return "delegate"
  if (call.name === "bash") {
    const program = typeof call.args.command === "string" ? firstProgram(call.args.command) : ""
    if (program === "git" || program === "gh") return "git"
    if (program.startsWith("cue")) return "cue"
    return "shell"
  }
  return call.name
}

/** Number of calls per category, most frequent first. */
export function categoryCounts(calls: readonly TrailCall[]): [string, number][] {
  const counts = new Map<string, number>()
  for (const call of calls) counts.set(category(call), (counts.get(category(call)) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])
}

function compactArgs(args: Record<string, unknown>): string {
  return Object.entries(args)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ")
}
