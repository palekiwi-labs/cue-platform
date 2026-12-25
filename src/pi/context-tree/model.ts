import { countTokens } from "gpt-tokenizer"

export type Mark = "injected" | "patched" | "changed" | "new"

export interface TreeNode {
  label: string
  tokens: number
  content?: string
  marks?: Mark[]
  children?: TreeNode[]
}

type Block = { type: string; [key: string]: unknown }

export interface WireMessage {
  role: string
  content?: unknown
  sections?: Record<string, string | null>
  toolsAdded?: { name: string; description?: string; parameters?: unknown }[]
  toolsRemoved?: { name: string }[]
  toolName?: string
  [key: string]: unknown
}

export interface Capture {
  at: number
  messages: WireMessage[]
}

export interface Extras {
  skills?: { name: string; filePath?: string; description?: string }[]
  contextFiles?: { path: string; content?: string }[]
}

export function tokens(text: string): number {
  return text === "" ? 0 : countTokens(text)
}

function leaf(label: string, content: string, marks?: Mark[]): TreeNode {
  return { label, tokens: tokens(content), content, ...(marks?.length ? { marks } : {}) }
}

function branch(label: string, children: TreeNode[], marks?: Mark[]): TreeNode {
  const total = children.reduce((n, c) => n + c.tokens, 0)
  return { label, tokens: total, children, ...(marks?.length ? { marks } : {}) }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return (content as Block[])
    .map((b) => (b.type === "text" ? String(b.text ?? "") : ""))
    .filter((t) => t !== "")
    .join("\n")
}

const TOP_TAG = /^<([A-Za-z][\w-]*)(?:\s[^>]*)?>\s*$/

/** Split text into top-level tag blocks; loose text between them becomes "text". */
export function splitTagged(text: string): { name: string; text: string }[] {
  const lines = text.split("\n")
  const out: { name: string; text: string }[] = []
  let loose: string[] = []
  const flush = () => {
    const t = loose.join("\n")
    if (t.trim() !== "") out.push({ name: "text", text: t })
    loose = []
  }
  for (let i = 0; i < lines.length; i++) {
    const open = TOP_TAG.exec(lines[i]!)
    const close = open ? lines.findIndex((l, j) => j > i && l.trim() === `</${open[1]}>`) : -1
    if (!open || close < 0) {
      loose.push(lines[i]!)
      continue
    }
    flush()
    out.push({ name: open[1]!, text: lines.slice(i, close + 1).join("\n") })
    i = close
  }
  flush()
  return out
}

function taggedNode(label: string, text: string, marks?: Mark[]): TreeNode {
  const parts = splitTagged(text)
  if (parts.length <= 1) return leaf(label, text, marks)
  const node = branch(label, parts.map((p) => leaf(p.name === "text" ? "text" : `<${p.name}>`, p.text)), marks)
  return { ...node, tokens: tokens(text), content: text }
}

function toolNode(t: { name: string; description?: string; parameters?: unknown }): TreeNode {
  const body = `${t.description ?? ""}\n\n${JSON.stringify(t.parameters ?? {}, null, 2)}`
  return leaf(t.name, body)
}

function isInjected(m: WireMessage, text: string): boolean {
  if (m.role !== "user") return false
  return splitTagged(text.trim()).every((p) => p.name !== "text")
}

function messageNode(m: WireMessage, index: number, fresh: boolean): TreeNode {
  const marks: Mark[] = fresh ? ["new"] : []
  const head = `#${index} ${m.role}`
  if (m.role === "system") {
    const kids: TreeNode[] = []
    const base = textOf(m.content)
    if (base) kids.push(leaf("content", base))
    for (const [name, value] of Object.entries(m.sections ?? {})) {
      kids.push(value === null ? leaf(`${name} (removed)`, "") : leaf(name, value))
    }
    for (const t of m.toolsAdded ?? []) kids.push({ ...toolNode(t), label: `+tool ${t.name}` })
    for (const t of m.toolsRemoved ?? []) kids.push(leaf(`-tool ${t.name}`, ""))
    return branch(`${head} patch`, kids, marks)
  }
  if (m.role === "assistant" && Array.isArray(m.content)) {
    const kids = (m.content as Block[]).map((b) => {
      if (b.type === "text") return leaf("text", String(b.text ?? ""))
      if (b.type === "thinking") return leaf("thinking", String(b.thinking ?? ""))
      if (b.type === "toolCall") return leaf(`call ${String(b.name)}`, JSON.stringify(b.arguments ?? {}, null, 2))
      return leaf(b.type, JSON.stringify(b, null, 2))
    })
    return branch(head, kids, marks)
  }
  const text = textOf(m.content)
  if (m.role === "toolResult") return leaf(`${head} ${m.toolName ?? ""}`.trim(), text, marks)
  if (isInjected(m, text)) marks.push("injected")
  return taggedNode(head, text, marks)
}

/** Final value of every section after replaying later system patches, with the patching indices. */
function replaySections(messages: WireMessage[]): Map<string, { text: string; patchedAt: number[] }> {
  const out = new Map<string, { text: string; patchedAt: number[] }>()
  messages.forEach((m, i) => {
    if (m.role !== "system") return
    for (const [name, value] of Object.entries(m.sections ?? {})) {
      const prev = out.get(name)
      if (value === null) {
        out.delete(name)
        continue
      }
      out.set(name, { text: value, patchedAt: i === 0 ? [] : [...(prev?.patchedAt ?? []), i] })
    }
  })
  return out
}

function currentTools(messages: WireMessage[]): NonNullable<WireMessage["toolsAdded"]> {
  const tools = new Map<string, NonNullable<WireMessage["toolsAdded"]>[number]>()
  for (const m of messages) {
    if (m.role !== "system") continue
    for (const t of m.toolsRemoved ?? []) tools.delete(t.name)
    for (const t of m.toolsAdded ?? []) tools.set(t.name, t)
  }
  return [...tools.values()]
}

/** Build the tree of one request; `previous` marks what changed since the last captured request. */
export function buildTree(capture: Capture, previous?: Capture, extras: Extras = {}): TreeNode[] {
  const msgs = capture.messages
  const lead = msgs[0]?.role === "system" ? msgs[0] : undefined
  const prevSections = previous ? replaySections(previous.messages) : undefined

  const systemKids: TreeNode[] = []
  const base = lead ? textOf(lead.content) : ""
  if (base) systemKids.push(taggedNode("base prompt", base))
  for (const [name, s] of replaySections(msgs)) {
    const marks: Mark[] = []
    if (s.patchedAt.length) marks.push("patched")
    if (prevSections && prevSections.get(name)?.text !== s.text) marks.push("changed")
    const label = s.patchedAt.length ? `${name} (patched at #${s.patchedAt.join(", #")})` : name
    systemKids.push(taggedNode(label, s.text, marks))
  }
  const tree: TreeNode[] = [branch("system prompt", systemKids)]

  tree.push(branch(`tools (${currentTools(msgs).length})`, currentTools(msgs).map(toolNode)))

  if (extras.contextFiles?.length) {
    tree.push({
      ...branch("context files (in system prompt)", extras.contextFiles.map((f) => leaf(f.path, f.content ?? ""))),
      tokens: 0,
    })
  }
  if (extras.skills?.length) {
    const skills = extras.skills.map((s) => leaf(s.name, `${s.description ?? ""}\n\n${s.filePath ?? ""}`.trim()))
    tree.push({ ...branch(`skills (${skills.length}, in system prompt)`, skills), tokens: 0 })
  }

  const prevCount = previous?.messages.length ?? msgs.length
  const rest = msgs.map((m, i) => ({ m, i })).filter(({ i }) => !(i === 0 && lead))
  tree.push(branch(`messages (${rest.length})`, rest.map(({ m, i }) => messageNode(m, i, !!previous && i >= prevCount))))
  return tree
}
