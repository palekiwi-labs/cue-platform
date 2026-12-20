import { statSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI, MessageRenderOptions, Theme } from "@earendil-works/pi-coding-agent"
import { stripFrontmatter } from "@earendil-works/pi-coding-agent"
import { Text } from "@earendil-works/pi-tui"
import { countTokens } from "gpt-tokenizer"
import { CUE_CONTEXT_TYPE, type CueContextDetails } from "./lib/current-context"
import { buildSkillBlock, INJECTED_SKILLS } from "./skill-injection"

export interface InjectionSection {
  label: string
  tokens: number
}

export interface InjectionSummary {
  address?: string
  kind?: string
  sections: InjectionSection[]
  total: number
}

const BAR_WIDTH = 16
const LABELS: Record<string, string> = {
  identity: "identity",
  "context-body": "context body",
  documents: "documents",
  handoff: "hand-off",
  "recent-artifacts": "recent artifacts",
}

function sectionLabel(tag: string, attrs: string, body: string): string {
  if (tag === "log") {
    const latest = /latest="(\d+)"/.exec(attrs)?.[1]
    const total = /total="(\d+)"/.exec(attrs)?.[1]
    return latest && total ? `log (${latest} of ${total})` : "log"
  }
  if (tag === "tasks") {
    const n = body.split("\n").filter((l) => l.trim() !== "").length
    return `tasks (${n})`
  }
  return LABELS[tag] ?? tag
}

/**
 * Split an injected cue-context message into its sections and count each
 * with the o200k tokenizer. Text before the explore block is the session
 * preamble and text after it is the note; loose lines inside it count only
 * toward the total.
 */
export function summarizeInjection(content: string): InjectionSummary {
  const lines = content.replace(/\r\n/g, "\n").split("\n")
  const sections: InjectionSection[] = []
  const summary: InjectionSummary = { sections, total: 0 }
  let phase: "session" | "explore" | "note" = "session"
  let loose: string[] = []

  const flushLoose = () => {
    const text = loose.join("\n").trim()
    loose = []
    if (text === "" || phase === "explore") return
    sections.push({ label: phase, tokens: countTokens(text) })
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const explore = /^<cue-context-explore address="([^"]*)"[^>]*>$/.exec(line)
    if (explore) {
      flushLoose()
      summary.address = explore[1]
      phase = "explore"
      continue
    }
    if (line === "</cue-context-explore>") {
      flushLoose()
      phase = "note"
      continue
    }
    const open = /^<([a-z][a-z-]*)((?: [^>]*)?)>$/.exec(line)
    const close = open ? lines.indexOf(`</${open[1]}>`, i + 1) : -1
    if (!open || close < 0) {
      loose.push(line)
      continue
    }
    flushLoose()
    const tag = open[1]!
    const body = lines.slice(i + 1, close).join("\n")
    if (tag === "identity") {
      summary.kind = /^kind: (.+)$/m.exec(body)?.[1]
        }
    const block = lines.slice(i, close + 1).join("\n")
    sections.push({ label: sectionLabel(tag, open[2] ?? "", body), tokens: countTokens(block) })
    i = close
  }
  flushLoose()
  summary.total = countTokens(content)
  return summary
}

const PACKAGE_SKILLS = resolve(dirname(fileURLToPath(import.meta.url)), "../../skills")
let skillCache: { key: string; tokens: number } | undefined

/**
 * Tokens of the skill block the system prompt carries on every turn,
 * measured from the injected skill files with an empty session state;
 * undefined when any of them cannot be read.
 */
export function skillBlockTokens(root = PACKAGE_SKILLS): number | undefined {
  try {
    const paths = INJECTED_SKILLS.map((name) => join(root, name, "SKILL.md"))
    const key = paths.map((p) => `${p}:${statSync(p).mtimeMs}`).join("|")
    if (skillCache?.key === key) return skillCache.tokens
    const skills = paths.map((path, i) => ({
      name: INJECTED_SKILLS[i]!,
      path,
      body: stripFrontmatter(readFileSync(path, "utf8")),
    }))
    const tokens = countTokens(buildSkillBlock(skills, ""))
    skillCache = { key, tokens }
    return tokens
  } catch {
    return undefined
  }
}

export function fmtTok(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`
}

function bar(tokens: number, max: number): string {
  if (max <= 0) return ""
  const eighths = Math.max(1, Math.round((tokens / max) * BAR_WIDTH * 8))
  const full = Math.floor(eighths / 8)
  const part = eighths % 8
  return "█".repeat(full) + (part ? " ▏▎▍▌▋▊▉"[part]! : "")
}

/** Lines of the collapsed view, without the expand hint. */
export function collapsedLines(
  theme: Theme,
  summary: InjectionSummary,
  skillTokens: number | undefined,
): string[] {
  const tags = summary.kind ?? ""
  const head =
    theme.fg("accent", theme.bold("cue context")) +
    (summary.address ? `  ${summary.address}` : "") +
    (tags ? theme.fg("muted", `  ${tags}`) : "")
  const totals =
    `~${fmtTok(summary.total)} tokens injected` +
    (skillTokens === undefined
      ? ""
      : theme.fg("muted", `  ·  cue skills in system prompt ~${fmtTok(skillTokens)} every turn`))
  const width = Math.max(0, ...summary.sections.map((s) => s.label.length))
  const max = Math.max(0, ...summary.sections.map((s) => s.tokens))
  const rows = summary.sections.map(
    (s) =>
      `  ${s.label.padEnd(width)}  ${fmtTok(s.tokens).padStart(6)}  ` +
      theme.fg("dim", bar(s.tokens, max)),
  )
  return [head, totals, ...rows]
}

/**
 * Render cue-context injections collapsed to the token breakdown recorded
 * in their details; the expand key shows the full injected text.
 */
export function registerInjectionRenderer(pi: ExtensionAPI): void {
  pi.registerMessageRenderer<CueContextDetails>(
    CUE_CONTEXT_TYPE,
    (message, options: MessageRenderOptions, theme) => {
      const summary = message.details?.summary
      if (!summary) return undefined
      const lines = collapsedLines(theme, summary, skillBlockTokens())
      if (options.expanded) {
        const text = typeof message.content === "string"
          ? message.content
          : message.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")
        lines.push("", text)
      } else {
        lines.push(theme.fg("dim", `  ${options.keyHint("app.tools.expand", "to expand")}`))
      }
      return new Text(lines.join("\n"), options.outputPad, 0)
    },
  )
}
