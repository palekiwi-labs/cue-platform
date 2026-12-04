const LIST_ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])( *)(.*)$/
const THEMATIC_BREAK = /^ {0,3}([-*_])( *\1){2,} *$/
const INTERRUPTS_LAZY = /^ {0,3}(>|#{1,6}(\s|$))/
const FENCE_LINE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const ATX_HEADING = /^ {0,3}#{1,6}(\s|$)/
const QUESTIONS_HEADING = /^ {0,3}#{1,6}\s+questions\s*(#+\s*)?$/i
const ANCHOR_LINK = /\[[^\]]*\]\(<?#([^)\s>]+)>?\)/g

/**
 * A loose GitHub-style slug: lowercase, Markdown emphasis and code marks and
 * punctuation dropped, runs of spaces and hyphens joined by one hyphen.
 */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/[\s-]+/g, "-")
}

/** The title of a top-level ATX heading line, without its marks; undefined for other lines. */
export function headingTitle(line: string): string | undefined {
  if (!ATX_HEADING.test(line)) return undefined
  return line.replace(/^ {0,3}#{1,6}/, "").replace(/\s#+\s*$/, "").trim()
}

/** The slugs of the in-page anchor links (`[text](#anchor)`) in `text`, in order, without repeats. */
export function anchorLinks(text: string): string[] {
  const slugs: string[] = []
  for (const [, target] of text.matchAll(ANCHOR_LINK)) {
    let decoded = target!
    try {
      decoded = decodeURIComponent(decoded)
    } catch {}
    const s = slug(decoded)
    if (s !== "" && !slugs.includes(s)) slugs.push(s)
  }
  return slugs
}

/**
 * The index among `titles` of the heading an anchor `target` slug points at:
 * an exact slug match, else the first heading whose slug starts with the
 * target or that the target starts with. -1 when none matches.
 */
export function matchHeading(target: string, titles: readonly string[]): number {
  const slugs = titles.map(slug)
  const exact = slugs.indexOf(target)
  if (exact >= 0) return exact
  return slugs.findIndex((s) => s !== "" && (s.startsWith(target) || target.startsWith(s)))
}

/**
 * A run of source lines rendered as one unit, dedented by `indent` columns.
 * `heading` is set on a chunk that starts with a top-level ATX heading.
 */
export interface SourceChunk {
  text: string
  indent: number
  heading?: boolean
}

interface ListMarker {
  content: number
  rest: string
}

interface OpenFence {
  fence: string
  base: number
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

function fenceLine(line: string): { pad: number; fence: string; info: string } | undefined {
  const match = FENCE_LINE.exec(line)
  if (!match) return undefined
  return { pad: match[1]!.length, fence: match[2]!, info: match[3]! }
}

function fenceOpener(line: string, base: number): OpenFence | undefined {
  const rel = indentOf(line) - base
  if (rel < 0 || rel > 3) return undefined
  const open = fenceLine(line.trimStart())
  if (!open || (open.fence[0] === "`" && open.info.includes("`"))) return undefined
  return { fence: open.fence, base }
}

function closesFence(line: string, open: OpenFence): boolean {
  if (indentOf(line) - open.base > 3) return false
  const close = fenceLine(line.trimStart())
  return close !== undefined && close.fence[0] === open.fence[0] && close.fence.length >= open.fence.length &&
    close.info.trim() === ""
}

function listMarker(line: string): ListMarker | undefined {
  if (THEMATIC_BREAK.test(line)) return undefined
  const match = LIST_ITEM.exec(line)
  if (!match) return undefined
  const [, pad, marker, , spaces, rest] = match
  if (spaces === "" && rest !== "") return undefined
  const gap = rest === "" || spaces!.length > 4 ? 1 : spaces!.length
  return { content: pad!.length + marker!.length + gap, rest: rest! }
}

function fencedContent(source: string): string | undefined {
  const lines = source.split("\n")
  const open = lines.length >= 2 ? fenceLine(lines[0]!) : undefined
  if (!open || (open.fence[0] === "`" && open.info.includes("`"))) return undefined
  const closes = (line: string) => {
    const close = fenceLine(line)
    return close !== undefined && close.fence[0] === open.fence[0] && close.fence.length >= open.fence.length && close.info.trim() === ""
  }
  const inner = lines.slice(1, -1)
  if (!closes(lines.at(-1)!) || inner.some(closes)) return undefined
  const content = inner.map((l) => l.slice(Math.min(open.pad, indentOf(l)))).join("\n")
  return content.trim() === "" ? undefined : content
}

function inlineContent(source: string): string | undefined {
  if (source.includes("\n")) return undefined
  const ticks = /^`+/.exec(source)?.[0]
  if (!ticks || source.length <= 2 * ticks.length) return undefined
  const inner = source.slice(ticks.length, -ticks.length)
  if (!source.endsWith(ticks) || inner.startsWith("`") || inner.endsWith("`")) return undefined
  if ((inner.match(/`+/g) ?? []).some((run) => run.length === ticks.length)) return undefined
  if (inner.trim() === "") return undefined
  return inner.length >= 2 && inner.startsWith(" ") && inner.endsWith(" ") ? inner.slice(1, -1) : inner
}

function listItemCode(source: string): string | undefined {
  if (source.includes("\n")) return undefined
  const item = listMarker(source)
  return item && inlineContent(item.rest.trim())
}

/**
 * Where a message's questions section starts among its chunks, the first
 * chunk after its heading (the heading chunk itself when it holds text of its
 * own), and how many questions it holds.
 */
export interface QuestionsSection {
  start: number
  first: number
  count: number
}

/**
 * The questions section of a message's chunks: from its last top-level ATX
 * heading titled Questions (any level, any case) to the end. The count is
 * the number of top-level list items after the heading, else the number of
 * chunks after it, else one when the heading chunk holds text of its own.
 * Undefined when there is no such heading or nothing follows it.
 */
export function questionsSection(chunks: readonly SourceChunk[]): QuestionsSection | undefined {
  const start = chunks.findLastIndex((c) => c.heading && QUESTIONS_HEADING.test(c.text.split("\n")[0]!))
  if (start < 0) return undefined
  const rest = chunks.slice(start + 1)
  const items = rest.filter((c) => c.indent === 0 && listMarker(c.text.split("\n")[0]!) !== undefined).length
  const own = chunks[start]!.text.includes("\n")
  const count = items || rest.length || (own ? 1 : 0)
  return count > 0 ? { start, first: own ? start : start + 1, count } : undefined
}

/**
 * The text to copy for a chunk's Markdown source: the content of a chunk
 * that is wholly one closed fenced code block, one inline code span, or one
 * list item holding only an inline code span, without its fences, info
 * string, backticks or list marker; otherwise the source as is.
 */
export function copyText(source: string): string {
  const trimmed = source.replace(/\s+$/, "").replace(/^(\s*\n)+/, "")
  return fencedContent(trimmed) ?? inlineContent(trimmed.trim()) ?? listItemCode(trimmed) ?? source
}

/**
 * Split Markdown source into chunks. Blank lines separate chunks, except
 * inside a fenced code block. A fenced block is always one chunk of its own,
 * and an unclosed fence runs to the end, or to the end of the list item it
 * is in. A top-level ATX heading line starts a chunk. A line opening a
 * top-level list item
 * starts a chunk that keeps its indented and lazy continuation lines and its
 * nested lists. Chunks that continue a list item, including fences inside
 * it, are dedented to the item's content column so they render as list
 * content, and keep that indent for display.
 */
export function sourceChunks(source: string): SourceChunk[] {
  const chunks: SourceChunk[] = []
  let run: string[] = []
  let indent = 0
  let item: ListMarker | undefined
  let lazy = false
  let fence: OpenFence | undefined
  let heading = false
  const flush = () => {
    if (run.length > 0) {
      const text = run.map((l) => l.slice(Math.min(indent, indentOf(l)))).join("\n")
      chunks.push(heading ? { text, indent, heading } : { text, indent })
    }
    run = []
    indent = 0
    heading = false
  }
  const start = (line: string, at: number) => {
    flush()
    indent = at
    run.push(line)
  }
  for (const line of source.replace(/\t/g, "   ").split(/\r?\n/)) {
    if (fence && fence.base > 0 && line.trim() !== "" && indentOf(line) < fence.base) {
      fence = undefined
      flush()
    }
    if (fence) {
      run.push(line)
      if (closesFence(line, fence)) {
        fence = undefined
        lazy = false
        flush()
      }
      continue
    }
    if (line.trim() === "") {
      flush()
      lazy = false
      continue
    }
    const marker = listMarker(line)
    if (item !== undefined && indentOf(line) >= item.content) {
      fence = fenceOpener(line, item.content)
      if (fence) start(line, item.content)
      else {
        if (run.length === 0) indent = item.content
        run.push(line)
      }
      lazy = !fence
      continue
    }
    fence = fenceOpener(line, 0)
    if (fence) {
      item = undefined
      start(line, 0)
      continue
    }
    if (marker) {
      item = marker
      lazy = true
      start(line, 0)
      continue
    }
    if (item !== undefined) {
      if (lazy && run.length > 0 && !INTERRUPTS_LAZY.test(line) && !THEMATIC_BREAK.test(line)) {
        run.push(line)
        continue
      }
      item = undefined
      flush()
    }
    if (ATX_HEADING.test(line)) {
      start(line, 0)
      heading = true
      continue
    }
    run.push(line)
  }
  flush()
  return chunks
}
