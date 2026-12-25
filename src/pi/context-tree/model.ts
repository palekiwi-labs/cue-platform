import { countTokens } from "gpt-tokenizer"

export type Mark = "injected" | "patched" | "changed" | "new"

export type Kind = "group" | "section" | "tag" | "text" | "tool" | "file" | "skill" | "user" | "assistant" | "result" | "patch" | "thinking" | "call"

export interface TreeNode {
  kind: Kind
  label: string
  counted?: false
  /** Where an uncounted node's text already sits, e.g. "in skills". */
  within?: string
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
  /** Rendered prompt replayed from the transcript, and the prompt the turn actually used. */
  prompt?: { rendered: string; effective: string }
  skills?: { name: string; filePath?: string; description?: string }[]
  contextFiles?: { path: string; content?: string }[]
}

export function tokens(text: string): number {
  return text === "" ? 0 : countTokens(text)
}

function leaf(kind: Kind, label: string, content: string, marks?: Mark[]): TreeNode {
  return { kind, label, tokens: tokens(content), content, ...(marks?.length ? { marks } : {}) }
}

function branch(kind: Kind, label: string, children: TreeNode[], marks?: Mark[]): TreeNode {
  const total = children.reduce((n, c) => n + (c.counted === false ? 0 : c.tokens), 0)
  return { kind, label, tokens: total, children, ...(marks?.length ? { marks } : {}) }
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

function taggedNode(kind: Kind, label: string, text: string, marks?: Mark[]): TreeNode {
  const parts = splitTagged(text)
  if (parts.length <= 1) return leaf(kind, label, text, marks)
  const kids = parts.map((p) => (p.name === "text" ? leaf("text", "text", p.text) : leaf("tag", `<${p.name}>`, p.text)))
  const node = branch(kind, label, kids, marks)
  return { ...node, tokens: tokens(text), content: text }
}

function toolNode(t: { name: string; description?: string; parameters?: unknown }): TreeNode {
  const body = `${t.description ?? ""}\n\n${JSON.stringify(t.parameters ?? {}, null, 2)}`
  return leaf("tool", t.name, body)
}

function isInjected(m: WireMessage, text: string): boolean {
  if (m.role !== "user") return false
  return splitTagged(text.trim()).every((p) => p.name !== "text")
}

function messageNode(m: WireMessage, index: number, fresh: boolean, pastTurn: boolean): TreeNode {
  const marks: Mark[] = fresh ? ["new"] : []
  const head = `#${index}`
  if (m.role === "system") {
    const kids: TreeNode[] = []
    const base = textOf(m.content)
    if (base) kids.push(leaf("text", "content", base))
    for (const [name, value] of Object.entries(m.sections ?? {})) {
      kids.push(value === null ? leaf("section", `${name} (removed)`, "") : leaf("section", name, value))
    }
    for (const t of m.toolsAdded ?? []) kids.push({ ...toolNode(t), label: `+${t.name}` })
    for (const t of m.toolsRemoved ?? []) kids.push(leaf("tool", `-${t.name}`, ""))
    return branch("patch", head, kids, marks)
  }
  if (m.role === "assistant" && Array.isArray(m.content)) {
    const kids = (m.content as Block[]).map((b) => {
      if (b.type === "text") return leaf("text", "text", String(b.text ?? ""))
      if (b.type === "thinking") {
        const node = leaf("thinking", "thinking", String(b.thinking ?? ""))
        return pastTurn ? { ...node, counted: false as const, within: "dropped by provider" } : node
      }
      if (b.type === "toolCall") return leaf("call", String(b.name), JSON.stringify(b.arguments ?? {}, null, 2))
      return leaf("text", b.type, JSON.stringify(b, null, 2))
    })
    return branch("assistant", head, kids, marks)
  }
  const text = textOf(m.content)
  if (m.role === "toolResult") return leaf("result", `${head} ${m.toolName ?? ""}`.trim(), text, marks)
  if (isInjected(m, text)) marks.push("injected")
  return taggedNode("user", head, text, marks)
}

/** Index of the system message declaring the prompt; injected messages may precede it. */
function declarationIndex(messages: WireMessage[]): number {
  return messages.findIndex((m) => m.role === "system")
}

/** Final value of every section after replaying later system patches, with the patching indices. */
function replaySections(messages: WireMessage[]): Map<string, { text: string; patchedAt: number[] }> {
  const out = new Map<string, { text: string; patchedAt: number[] }>()
  const decl = declarationIndex(messages)
  messages.forEach((m, i) => {
    if (m.role !== "system") return
    for (const [name, value] of Object.entries(m.sections ?? {})) {
      const prev = out.get(name)
      if (value === null) {
        out.delete(name)
        continue
      }
      out.set(name, { text: value, patchedAt: i === decl ? [] : [...(prev?.patchedAt ?? []), i] })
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

/** The prompt text replayed from the transcript's system messages, before per-turn additions. */
export function renderedPrompt(messages: WireMessage[]): string {
  const base = messages.filter((m) => m.role === "system").map((m) => textOf(m.content))
  const sections = [...replaySections(messages).values()].map((s) => s.text)
  return [...base, ...sections].filter((p) => p.length > 0).join("\n\n")
}

/** Build the tree of one request; `previous` marks what changed since the last captured request. */
export function buildTree(capture: Capture, previous?: Capture, extras: Extras = {}): TreeNode[] {
  const msgs = capture.messages
  const decl = declarationIndex(msgs)
  const lead = decl >= 0 ? msgs[decl] : undefined
  const prevSections = previous ? replaySections(previous.messages) : undefined

  const systemKids: TreeNode[] = []
  const base = lead ? textOf(lead.content) : ""
  if (base) systemKids.push(taggedNode("section", "base prompt", base))
  for (const [name, s] of replaySections(msgs)) {
    const marks: Mark[] = []
    if (s.patchedAt.length) marks.push("patched")
    if (prevSections && prevSections.get(name)?.text !== s.text) marks.push("changed")
    const label = s.patchedAt.length ? `${name} (patched at #${s.patchedAt.join(", #")})` : name
    systemKids.push(taggedNode("section", label, s.text, marks))
  }
  const p = extras.prompt
  if (p && p.effective !== p.rendered) {
    if (p.effective.startsWith(p.rendered)) {
      systemKids.push(taggedNode("section", "turn additions", p.effective.slice(p.rendered.length).replace(/^\n+/, ""), ["injected"]))
    } else {
      systemKids.push(taggedNode("section", "effective prompt (rewritten)", p.effective, ["changed"]))
    }
  }
  const tree: TreeNode[] = [branch("group", "system prompt", systemKids)]

  tree.push(branch("group", "tools", currentTools(msgs).map(toolNode)))

  const sections = [...replaySections(msgs)]
  const within = (needle: string | undefined): string => {
    const probe = needle?.trim().slice(0, 200)
    const hit = probe ? sections.find(([, sec]) => sec.text.includes(probe)) : undefined
    return hit ? `in ${hit[0]}` : "not found in prompt"
  }
  const uncounted = (label: string, kids: TreeNode[]): TreeNode => {
    const places = [...new Set(kids.map((k) => k.within))]
    const node = branch("group", label, kids)
    return { ...node, tokens: kids.reduce((n, k) => n + k.tokens, 0), counted: false, within: places.join(", ") }
  }
  if (extras.contextFiles?.length) {
    const files = extras.contextFiles.map((f) => ({ ...leaf("file", f.path, f.content ?? ""), counted: false as const, within: within(f.content) }))
    tree.push(uncounted("context files", files))
  }
  if (extras.skills?.length) {
    const skills = extras.skills.map((s) => ({
      ...leaf("skill", s.name, `${s.description ?? ""}\n\n${s.filePath ?? ""}`.trim()),
      counted: false as const,
      within: within(s.filePath),
    }))
    tree.push(uncounted("skills", skills))
  }

  const prevCount = previous?.messages.length ?? msgs.length
  const lastUser = msgs.findLastIndex((m) => m.role === "user")
  const rest = msgs.map((m, i) => ({ m, i })).filter(({ i }) => i !== decl)
  tree.push(branch("group", "messages", rest.map(({ m, i }) => messageNode(m, i, !!previous && i >= prevCount, i < lastUser))))
  return tree
}

export interface Calibration {
  ratio: number
  replies: number
}

function visibleTokens(content: unknown): number {
  if (!Array.isArray(content)) return 0
  return (content as Block[]).reduce((n, b) => {
    if (b.type === "text") return n + tokens(String(b.text ?? ""))
    if (b.type === "toolCall") return n + tokens(JSON.stringify(b.arguments ?? {}))
    return n
  }, 0)
}

/**
 * Ratio of the provider's own output counts to local counts of the same text,
 * over the assistant replies of the given model. Reasoning tokens are left out
 * on both sides since the transcript holds only a summary of them.
 */
export function calibrate(messages: WireMessage[], model?: string): Calibration | undefined {
  let provider = 0
  let local = 0
  let replies = 0
  for (const m of messages) {
    if (m.role !== "assistant" || (model && m.model !== model)) continue
    const usage = m.usage as { output?: number; reasoning?: number } | undefined
    const visible = (usage?.output ?? 0) - (usage?.reasoning ?? 0)
    const counted = visibleTokens(m.content)
    if (visible <= 0 || counted === 0) continue
    provider += visible
    local += counted
    replies++
  }
  if (replies === 0 || local === 0) return undefined
  return { ratio: provider / local, replies }
}

export function scaleTree(nodes: TreeNode[], ratio: number): TreeNode[] {
  return nodes.map((n) => ({
    ...n,
    tokens: Math.round(n.tokens * ratio),
    ...(n.children ? { children: scaleTree(n.children, ratio) } : {}),
  }))
}
