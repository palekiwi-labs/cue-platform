import {
  type Component,
  Markdown,
  type MarkdownTheme,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui"
import { anchorLinks, headingTitle, matchHeading, questionsSection, type SourceChunk, sourceChunks } from "./chunks"
import { artifactFilename } from "../browser/model"
import { chunkKey, TURN_NOTE, TurnComments } from "./comments"

/** Prose width the reader formats Markdown to, matching the editor's textwidth. */
export const TEXT_WIDTH = 80
/** Columns of blank space between the border and the text. */
export const PAD_X = 2
/** Terminal rows left free above and below the reader. */
export const MARGIN_Y = 1
/** Share of the terminal height the reader may take. */
export const MAX_HEIGHT = 0.75

const CHROME_X = 2 + 2 * PAD_X
const BORDER_Y = 2

interface ReaderTheme {
  fg(color: any, text: string): string
  bold(text: string): string
}

/** Overlay width for a terminal of `cols` columns: the text width plus chrome, capped. */
export function readerWidth(cols: number): number {
  return Math.max(CHROME_X + 1, Math.min(TEXT_WIDTH + CHROME_X, cols))
}

/** Rows the whole reader may take on a terminal of `rows` rows, borders included. */
export function readerHeight(rows: number): number {
  return Math.max(BORDER_Y + 1, Math.min(Math.floor(rows * MAX_HEIGHT), rows - 2 * MARGIN_Y))
}

function trimBlank(lines: string[]): string[] {
  let a = 0
  let b = lines.length
  while (a < b && lines[a]!.trim() === "") a++
  while (b > a && lines[b - 1]!.trim() === "") b--
  return lines.slice(a, b)
}

/** `markdown` with the ` (#anchor)` suffix of in-page links dropped, keeping other link URLs. */
export function anchorlessTheme(markdown: MarkdownTheme): MarkdownTheme {
  return { ...markdown, linkUrl: (text) => (/^\s*\(#/.test(text) ? "" : markdown.linkUrl(text)) }
}

function renderChunk(chunk: SourceChunk, inner: number, markdown: MarkdownTheme): string[] {
  const indent = Math.min(chunk.indent, Math.max(0, inner - 1))
  const pad = " ".repeat(indent)
  return trimBlank(new Markdown(chunk.text, 0, 0, markdown).render(inner - indent)).map((l) => pad + l)
}

/** Label above a comment in the reader. */
export const COMMENT_LABEL = "comment"
/** Label above the note on the whole turn in the reader. */
export const NOTE_LABEL = "note"
/** Gutter that marks comment rows. */
export const COMMENT_GUTTER = "┃ "

function plainText(text: string): string {
  return text
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, "")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "")
}

const PASTE_START = "\x1b[200~"
const FAINT = "\x1b[2m"
const NORMAL = "\x1b[22m"

/** `line` in the faint attribute, kept faint across the styles it contains. */
export function faint(line: string): string {
  return FAINT + line.replace(/\x1b\[[0-9;]*m/g, (sgr) => sgr + FAINT) + NORMAL
}

/** Reader key that toggles between the last message and all messages. */
export const MODE_KEY = "A"
/** Reader key that writes a new cue artifact and comments its address on the focused chunk. */
export const ARTIFACT_KEY = "a"
/** Artifact types the reader offers, in menu order. */
export const ARTIFACT_TYPES = ["tmp", "note", "trace", "task", "plan", "spec"] as const
/** Reader key that toggles chunk focus. */
export const FOCUS_KEY = "f"
/** Reader key that composes or edits the comment on the focused chunk. */
export const COMMENT_KEY = "c"
/** Reader key that composes or edits the free-text note on the whole turn. */
export const NOTE_KEY = "i"
/** Reader key that deletes the comment on the focused chunk. */
export const DELETE_KEY = "d"
/** Reader key that puts the quoted chunks, their comments and the note into the editor. */
export const REPLY_KEY = "enter"
/** Reader key that copies the focused chunk's source to the clipboard. */
export const COPY_KEY = "y"
/** Reader key that scrolls the focused chunk to the top of the view. */
export const TOP_KEY = "t"
/** Reader key that focuses the previous commented chunk of the displayed messages. */
export const PREV_COMMENT_KEY = "}"
/** Reader key that focuses the next commented chunk of the displayed messages. */
export const NEXT_COMMENT_KEY = "{"
/** Reader key that opens the displayed messages in the external editor. */
export const EDITOR_KEY = "ctrl+e"
/** Reader key that toggles the questions view of the last message. */
export const QUESTIONS_KEY = "n"
/** Reader key that follows a question's heading link from the questions view, and cycles its links after. */
export const LINK_KEY = "l"
/** Reader key that focuses the previous heading of the displayed messages. */
export const PREV_HEADING_KEY = "ctrl+up"
/** Reader key that focuses the next heading of the displayed messages. */
export const NEXT_HEADING_KEY = "ctrl+down"
/** Reader key that shows the previous turn of the session branch. */
export const PREV_TURN_KEY = "left"
/** Reader key that shows the next turn of the session branch. */
export const NEXT_TURN_KEY = "right"
/** Reader key that switches between the agent's messages and the user's message of the turn. */
export const VIEW_KEY = "tab"

/** What the reader shows of a turn: the agent's messages, or the read-only user message. */
export type ReaderView = "agent" | "user"

/** Where the displayed turn sits among the turns the reader can show. */
export interface TurnPosition {
  /** 0-based index of the turn, oldest first. */
  index: number
  total: number
  /** Whether the turn is the last turn of the session branch. */
  latest: boolean
}

/** The text editor the reader composes comments in. */
export interface CommentEditor {
  focused: boolean
  onSubmit?: (text: string) => void
  setText(text: string): void
  getExpandedText(): string
  insertTextAtCursor(text: string): void
  handleInput(data: string): void
  render(width: number): string[]
}

interface Chunk {
  start: number
  end: number
  key: string
  quote: string
  text: string
  note: number
  heading: boolean
}

interface ViewSpot {
  offset: number
  pin: number
  current: number
}

/** The one-line text input the artifact prompt reads the filename from. */
export interface PromptInput {
  focused: boolean
  getValue(): string
  handleInput(data: string): void
  render(width: number): string[]
}

/** A new artifact to write and comment on the chunk with `key`. */
export interface ArtifactRequest {
  key: string
  quote: string
  type: (typeof ARTIFACT_TYPES)[number]
  filename: string
}

interface ArtifactPrompt {
  key: string
  quote: string
  step: "type" | "name"
  typeIndex: number
  input: PromptInput
  error: string
}

interface Composer {
  editor: CommentEditor
  key: string
  pasted: boolean
}

interface Body {
  width: number
  all: boolean
  questions: boolean
  version: number
  lines: string[]
  owner: number[]
  lead: string[]
  chunks: Chunk[]
  /** Line of the note label, or -1 without a note. */
  note: number
}

/**
 * Boxed, scrollable view of one turn's assistant messages, or in the
 * read-only user view of the user message that opened it, rendered as
 * Markdown and separated by a rule. Shows the last message until toggled to
 * all messages. Grows with the content up to the rows `rows()` reports, then
 * scrolls. Opens in focus mode on the first chunk: the arrows step through
 * chunks (blank-line separated runs of source), stopping at either end, and
 * every chunk but the focused one is dimmed; ctrl+up and ctrl+down jump
 * between headings, } and { between commented chunks. Each chunk
 * may carry one draft comment, shown under it, and the turn one free-text
 * note, shown after the last message below a rule; both are composed in an editor at the
 * bottom of the reader. `showTurn` swaps in another turn with its own
 * comments; the header shows the turn's position when one is given.
 */
/** Where a turn's full view was left. */
export interface ReaderSpot {
  all: boolean
  focus: boolean
  current: number
  offset: number
  pin: number
}

export class TurnReader implements Component {
  private offset = 0
  private pin = 0
  private all = false
  private focus = true
  private current = 0
  private cache?: Body
  private composer?: Composer
  private prompt?: ArtifactPrompt
  private composeRows = 0
  private revealNext = false
  private revealNote = false
  private flash = ""
  private questions?: ViewSpot
  private followed?: { spot: ViewSpot; links: string[]; at: number }
  private view: ReaderView = "agent"

  constructor(
    private theme: ReaderTheme,
    markdown: MarkdownTheme,
    private messages: readonly string[],
    private rows: () => number,
    private running = false,
    private speakable = false,
    private comments = new TurnComments(),
    private position?: TurnPosition,
  ) {
    this.markdown = anchorlessTheme(markdown)
  }

  private markdown: MarkdownTheme

  /**
   * Show another turn with its own comments, keeping the last or all
   * messages mode and whether focus is on. The view starts over at the top,
   * on the first chunk. `view` says whose messages they are; the user view
   * is read-only. Ignored while composing.
   */
  showTurn(
    messages: readonly string[],
    comments: TurnComments,
    position: TurnPosition,
    running = false,
    view: ReaderView = "agent",
  ): boolean {
    if (this.composer) return false
    this.view = view
    this.messages = messages
    this.comments = comments
    this.position = position
    this.running = running
    this.questions = undefined
    this.followed = undefined
    this.pin = 0
    this.offset = 0
    this.current = 0
    this.flash = ""
    this.cache = undefined
    return true
  }

  /** Where the full view is: messages mode, focus, focused chunk and scroll. */
  spot(): ReaderSpot {
    const at: { current: number; offset: number; pin: number } = this.questions ?? { current: this.current, offset: this.offset, pin: this.pin }
    return { all: this.all, focus: this.focus, current: at.current, offset: at.offset, pin: at.pin }
  }

  /** Return to a spot from `spot()`; ignored while composing or when it does not fit the turn. */
  restore(spot: ReaderSpot): void {
    if (this.composer || (spot.all && this.messages.length < 2)) return
    this.questions = undefined
    this.followed = undefined
    ;({ all: this.all, focus: this.focus, current: this.current, offset: this.offset, pin: this.pin } = spot)
    this.cache = undefined
  }

  /** Whether the read-only user message is shown instead of the agent's messages. */
  userView(): boolean {
    return this.view === "user"
  }

  /** Whether the displayed turn is the latest turn of the session branch. */
  latest(): boolean {
    return this.position?.latest ?? true
  }

  invalidate(): void {
    this.cache = undefined
  }

  /** The messages currently displayed. */
  shown(): readonly string[] {
    return this.all ? this.messages : this.messages.slice(-1)
  }

  /** Switch between the last message and all messages, if there is more than one; not in the questions view. */
  toggle(): void {
    if (this.messages.length < 2 || this.questions || this.userView()) return
    this.all = !this.all
    this.pin = 0
    this.offset = 0
    this.current = 0
  }

  private questionsStart(): number | undefined {
    const last = this.messages.at(-1)
    return last === undefined ? undefined : questionsSection(sourceChunks(last))?.first
  }

  /** The number of questions in the last message's questions section, or 0 without one. */
  questionCount(): number {
    if (this.userView()) return 0
    const last = this.messages.at(-1)
    return last === undefined ? 0 : (questionsSection(sourceChunks(last))?.count ?? 0)
  }

  /** Whether the questions view is shown. */
  questionsShown(): boolean {
    return this.questions !== undefined
  }

  /**
   * Switch between the full view and the questions view, which shows only the
   * questions section of the last message without its heading, on its first
   * chunk at the top.
   * Leaving it restores the full view where it was. After a link was
   * followed from it, it reopens on the question the link was followed from.
   * Flashes when the last message has no questions section; ignored while
   * composing.
   */
  toggleQuestions(): boolean {
    if (this.composer || this.userView()) return false
    if (this.questions) {
      ;({ offset: this.offset, pin: this.pin, current: this.current } = this.questions)
      this.questions = undefined
      return true
    }
    if (this.questionsStart() === undefined) {
      this.showFlash("no questions")
      return false
    }
    this.questions = { offset: this.offset, pin: this.pin, current: this.current }
    const back = this.followed?.spot
    this.followed = undefined
    ;({ offset: this.offset, pin: this.pin, current: this.current } = back ?? { offset: 0, pin: 0, current: 0 })
    return true
  }

  private questionLinks(): { links: string[]; index: number } | undefined {
    const chunks = this.cache ? this.body(this.cache.width).chunks : []
    if (this.focus) {
      const links = anchorLinks(chunks[this.current]?.text ?? "")
      return links.length > 0 ? { links, index: this.current } : undefined
    }
    const last = this.offset + this.viewport() - 1
    for (const [index, c] of chunks.entries()) {
      if (c.end < this.offset || c.start > last) continue
      const links = anchorLinks(c.text)
      if (links.length > 0) return { links, index }
    }
    return undefined
  }

  /** Whether `follow` has a link to follow or cycle to. */
  linkable(): boolean {
    if (this.questions) return this.questionLinks() !== undefined
    return (this.followed?.links.length ?? 0) > 1
  }

  private showLink(link: string): boolean {
    const resolve = () => {
      const chunks = this.body(this.cache!.width).chunks
      const heads = chunks.flatMap((c, i) => (c.heading ? [i] : []))
      const at = matchHeading(link, heads.map((i) => headingTitle(chunks[i]!.text.split("\n")[0]!) ?? ""))
      return at < 0 ? undefined : heads[at]
    }
    let target = resolve()
    if (target === undefined && !this.all && this.messages.length > 1) {
      this.all = true
      target = resolve()
      if (target === undefined) this.all = false
    }
    if (target === undefined) return false
    if (!this.focus) this.focus = true
    this.current = target
    this.chunkToTop()
    return true
  }

  /**
   * In the questions view, follow the first heading link of the focused
   * question (with focus off, of the first question in view holding one):
   * leave the view and show the full view with the linked heading focused at
   * the top, switching to all messages when only an earlier message has it.
   * Pressed again in the full view, it cycles through the question's other
   * links. Reports the outcome in the footer; returns whether it moved.
   */
  follow(): boolean {
    if (!this.cache || this.composer || this.userView()) return false
    if (!this.questions) {
      const f = this.followed
      if (!f || f.links.length < 2) {
        this.showFlash(f ? "only one link" : `no link to follow (${QUESTIONS_KEY} questions)`)
        return false
      }
      f.at = (f.at + 1) % f.links.length
      const found = this.showLink(f.links[f.at]!)
      this.showFlash(found ? `link ${f.at + 1}/${f.links.length}` : `no section #${f.links[f.at]}`)
      return found
    }
    const found = this.questionLinks()
    if (!found) {
      this.showFlash("no link in this question")
      return false
    }
    const spot = { offset: this.offset, pin: this.pin, current: found.index }
    const full = this.questions
    this.questions = undefined
    ;({ offset: this.offset, pin: this.pin, current: this.current } = full)
    const link = found.links[0]!
    if (!this.showLink(link)) {
      this.questions = full
      ;({ offset: this.offset, pin: this.pin, current: this.current } = spot)
      this.showFlash(`no section #${link}`)
      return false
    }
    this.followed = { spot, links: found.links, at: 0 }
    const more = found.links.length > 1 ? ` · link 1/${found.links.length} (${LINK_KEY} next)` : ""
    this.showFlash(`${QUESTIONS_KEY} back to the question${more}`)
    return true
  }

  /** The texts to speak: the focused chunk's source in focus mode, else the messages or questions displayed. */
  spoken(): readonly string[] {
    if (!this.focus && this.questions) {
      const last = sourceChunks(this.messages.at(-1) ?? "")
      return [last.slice(this.questionsStart() ?? last.length).map((c) => c.text).join("\n\n")]
    }
    if (!this.focus) return this.shown()
    const text = this.focusedSource()
    return text === undefined ? [] : [text]
  }

  /** The focused chunk's Markdown source without its comment, or undefined when focus is off. */
  focusedSource(): string | undefined {
    if (!this.focus) return undefined
    const chunk = this.cache && this.body(this.cache.width).chunks[this.current]
    return chunk?.text
  }

  /** Show `text` in the footer in place of the key hints until cleared. */
  showFlash(text: string): void {
    this.flash = text
  }

  /** Restore the key hints in the footer. */
  clearFlash(): void {
    this.flash = ""
  }

  /** Whether chunk focus is on. */
  focused(): boolean {
    return this.focus
  }

  /** Toggle chunk focus; turning it on focuses the first chunk in view. */
  toggleFocus(): void {
    this.focus = !this.focus
    if (!this.focus) return
    const chunks = this.cache?.chunks ?? []
    const next = chunks.findIndex((c) => c.end >= this.offset)
    this.current = next < 0 ? Math.max(0, chunks.length - 1) : next
  }

  private body(inner: number): Body {
    const version = this.comments.version
    const questions = this.questions !== undefined
    const cached = this.cache
    if (cached?.width === inner && cached.all === this.all && cached.questions === questions && cached.version === version) {
      return cached
    }
    const rule = this.theme.fg("dim", "---")
    const body: Body = { width: inner, all: this.all, questions, version, lines: [], owner: [], lead: [], chunks: [], note: -1 }
    const shown = questions ? this.messages.slice(-1) : this.shown()
    const from = questions ? (this.questionsStart() ?? Infinity) : 0
    const base = this.messages.length - shown.length
    const mark = inner >= 6 ? COMMENT_GUTTER : COMMENT_GUTTER.trimEnd()
    const gutter = this.theme.fg("border", mark)
    const label = gutter + this.theme.fg("border", COMMENT_LABEL)
    const textWidth = Math.max(1, inner - visibleWidth(mark))
    const push = (line: string, chunk = -1, lead = "") => {
      body.lines.push(line)
      body.owner.push(chunk)
      body.lead.push(lead)
    }
    const pushText = (text: string, chunk = -1) => {
      for (const line of plainText(text).split("\n")) {
        for (const part of wrapTextWithAnsi(line, textWidth)) {
          push(gutter + (part === "" ? "" : this.theme.fg("muted", part)), chunk, gutter)
        }
      }
    }
    shown.forEach((text, i) => {
      if (i > 0) {
        push("")
        push(rule)
        push("")
      }
      let n = 0
      let pushed = 0
      for (const [j, chunk] of sourceChunks(text).entries()) {
        const lines = renderChunk(chunk, inner, this.markdown)
        if (lines.length === 0) continue
        const key = chunkKey(base + i, n++)
        if (j < from) continue
        if (pushed++ > 0) push("")
        const index = body.chunks.length
        const start = body.lines.length
        for (const line of lines) push(line, index)
        const comment = this.comments.get(key)
        let note = -1
        if (comment) {
          push("", index)
          note = body.lines.length
          push(label, index, label)
          pushText(comment.text, index)
        }
        body.chunks.push({ start, end: body.lines.length - 1, key, quote: chunk.text, text: chunk.text, note, heading: chunk.heading === true })
      }
    })
    const note = this.comments.note()
    if (note) {
      if (body.lines.length > 0) {
        push("")
        push(rule)
        push("")
      }
      body.note = body.lines.length
      const noteLabel = gutter + this.theme.fg("border", NOTE_LABEL)
      push(noteLabel, -1, noteLabel)
      pushText(note.text)
    }
    if (body.lines.length === 0) {
      const empty = this.theme.fg("dim", this.userView() ? "empty message" : "no reply text")
      push(empty, -1, empty)
    }
    this.current = Math.min(this.current, Math.max(0, body.chunks.length - 1))
    this.cache = body
    return body
  }

  private padY(): number {
    return readerHeight(this.rows()) > BORDER_Y + 2 ? 1 : 0
  }

  /** Rows available for the body. */
  viewport(): number {
    return Math.max(1, readerHeight(this.rows()) - BORDER_Y - 2 * this.padY() - this.composeRows)
  }

  private endOffset(): number {
    return Math.max(0, (this.cache?.lines.length ?? 0) - this.viewport())
  }

  private maxOffset(): number {
    return Math.max(this.endOffset(), this.pin)
  }

  scroll(delta: number): void {
    this.offset = Math.min(this.maxOffset(), Math.max(0, this.offset + delta))
    if (this.offset <= this.endOffset()) this.pin = 0
  }

  /** Step one chunk in focus mode when there are chunks, otherwise scroll one line. */
  move(direction: 1 | -1): void {
    if (this.focus && (this.cache?.chunks.length ?? 0) > 0) this.step(direction)
    else this.scroll(direction)
  }

  /** Focus the neighbouring chunk and scroll it into view; flash at either end. */
  step(direction: 1 | -1): void {
    const n = this.cache?.chunks.length ?? 0
    if (n === 0) return
    const next = this.current + direction
    if (next < 0) return this.showFlash("already at the first chunk")
    if (next >= n) return this.showFlash("already at the last chunk")
    this.current = next
    this.reveal()
  }

  /** Scroll the focused chunk's first line to the top of the view, in focus mode. */
  chunkToTop(): void {
    const chunk = this.focus ? this.cache?.chunks[this.current] : undefined
    if (!chunk) return
    this.pin = chunk.start
    this.offset = chunk.start
  }

  /**
   * Focus the previous or next commented chunk of the displayed messages, wrapping
   * past either end, and scroll its comment into view. Turning focus on first
   * if needed, the chunk it lands on counts when it is commented. Reports the
   * outcome in the footer; returns whether a chunk was focused.
   */
  jumpComment(direction: 1 | -1): boolean {
    if (!this.cache || this.composer || this.userView()) return false
    const { chunks } = this.body(this.cache.width)
    const marked = chunks.flatMap((c, i) => (c.note >= 0 ? [i] : []))
    const hidden = this.all && !this.questions ? 0 : this.comments.size - marked.length
    const reveal = this.questions ? `${QUESTIONS_KEY} full` : `${MODE_KEY} all`
    if (marked.length === 0) {
      this.showFlash(
        hidden > 0
          ? `no comments here · ${hidden} ${this.questions ? "outside the questions" : "in earlier messages"} (${reveal})`
          : `no comments (${COMMENT_KEY} comment)`,
      )
      return false
    }
    let from = this.current
    if (!this.focus) {
      this.toggleFocus()
      from = this.current - direction
    }
    const ahead = direction > 0 ? marked.filter((i) => i > from) : marked.filter((i) => i < from).reverse()
    const target = ahead[0] ?? (direction > 0 ? marked[0]! : marked.at(-1)!)
    const only = marked.length === 1 && target === from
    this.current = target
    this.revealComment()
    const where = only ? " · only comment" : ahead.length === 0 ? " · wrapped" : ""
    const more = hidden > 0 ? ` · ${hidden} hidden (${reveal})` : ""
    this.showFlash(`comment ${marked.indexOf(target) + 1}/${marked.length}${where}${more}`)
    return true
  }

  /**
   * Focus the previous or next ATX heading chunk of the displayed messages and
   * scroll it to the top of the view, without wrapping. Turning focus on
   * first if needed, the chunk it lands on counts when it is a heading.
   * Reports the outcome in the footer; returns whether a chunk was focused.
   */
  jumpHeading(direction: 1 | -1): boolean {
    if (!this.cache || this.composer) return false
    const { chunks } = this.body(this.cache.width)
    const marked = chunks.flatMap((c, i) => (c.heading ? [i] : []))
    if (marked.length === 0) {
      this.showFlash("no headings")
      return false
    }
    let from = this.current
    if (!this.focus) {
      this.toggleFocus()
      from = this.current - direction
    }
    const target = direction > 0 ? marked.find((i) => i > from) : marked.findLast((i) => i < from)
    if (target === undefined) {
      this.showFlash(direction > 0 ? "no next heading" : "no previous heading")
      return false
    }
    this.current = target
    this.chunkToTop()
    this.showFlash(`heading ${marked.indexOf(target) + 1}/${marked.length}`)
    return true
  }

  private revealComment(): void {
    const chunk = this.cache?.chunks[this.current]
    if (!chunk) return
    const view = this.viewport()
    if (chunk.note < 0 || chunk.end - chunk.start + 1 <= view) return this.reveal()
    this.offset = chunk.end - chunk.note + 1 <= view ? chunk.end - view + 1 : chunk.note
    this.scroll(0)
  }

  private commentsInView(): boolean {
    return this.cache?.chunks.some((c) => c.note >= 0) ?? false
  }

  private headingsInView(): boolean {
    return this.cache?.chunks.some((c) => c.heading) ?? false
  }

  private reveal(): void {
    if (this.composer?.key === TURN_NOTE || this.revealNote) {
      this.offset = this.endOffset()
      return this.scroll(0)
    }
    const chunk = this.cache?.chunks[this.current]
    if (!chunk) return
    const { start, end } = chunk
    const view = this.viewport()
    if (end - start + 1 >= view || start < this.offset) this.offset = start
    else if (end >= this.offset + view) this.offset = end - view + 1
    this.scroll(0)
  }

  /**
   * Compose the free-text note on the whole turn in `editor`. The editor
   * starts from the last unsaved note, else the saved one. Submitting saves;
   * empty text deletes. Focus is left as it is.
   */
  note(editor: CommentEditor): boolean {
    if (this.composer || this.userView()) return false
    editor.setText(this.comments.draft(TURN_NOTE))
    editor.focused = true
    editor.onSubmit = (text) => {
      this.comments.save(TURN_NOTE, "", text, this.composer?.pasted)
      editor.focused = false
      this.composer = undefined
      this.composeRows = 0
      this.revealNext = true
      this.revealNote = true
    }
    this.composer = { editor, key: TURN_NOTE, pasted: this.comments.note()?.pasted ?? false }
    return true
  }

  /** Whether a comment or the note is being composed. */
  composing(): boolean {
    return this.composer !== undefined
  }

  /** Whether the artifact prompt is open. */
  prompting(): boolean {
    return this.prompt !== undefined
  }

  /** Whether text is being typed: a comment, the note or an artifact filename. */
  typing(): boolean {
    return this.composer !== undefined || this.prompt?.step === "name"
  }

  /**
   * Open the artifact prompt on the focused chunk, turning focus on first if
   * needed: pick a type, then enter a filename in `input`.
   */
  artifact(input: PromptInput): boolean {
    if (this.composer || this.prompt || this.userView()) return false
    if (!this.focus) this.toggleFocus()
    const chunk = this.cache?.chunks[this.current]
    if (!chunk) return false
    input.focused = true
    this.prompt = { key: chunk.key, quote: chunk.quote, step: "type", typeIndex: 0, input, error: "" }
    return true
  }

  /**
   * Feed a key to the artifact prompt. Left and right (or h and l) pick the
   * type, enter moves on to the filename and then submits it, esc steps
   * back. Returns the request when a valid filename was submitted; the
   * prompt then closes.
   */
  promptInput(data: string): ArtifactRequest | undefined {
    const p = this.prompt
    if (!p) return undefined
    if (matchesKey(data, "escape")) {
      if (p.step === "name") p.step = "type"
      else this.closePrompt()
      return undefined
    }
    if (p.step === "type") {
      const n = ARTIFACT_TYPES.length
      if (matchesKey(data, "left") || data === "h") p.typeIndex = (p.typeIndex + n - 1) % n
      else if (matchesKey(data, "right") || data === "l") p.typeIndex = (p.typeIndex + 1) % n
      else if (matchesKey(data, "enter")) p.step = "name"
      return undefined
    }
    if (matchesKey(data, "enter")) {
      const type = ARTIFACT_TYPES[p.typeIndex]!
      const filename = artifactFilename(p.input.getValue(), true, type !== "tmp")
      if (!filename) {
        p.error = "enter a name"
        return undefined
      }
      this.closePrompt()
      return { key: p.key, quote: p.quote, type, filename }
    }
    p.input.handleInput(data)
    p.error = ""
    return undefined
  }

  /** Close the artifact prompt without writing anything. */
  closePrompt(): void {
    if (!this.prompt) return
    this.prompt.input.focused = false
    this.prompt = undefined
    this.composeRows = 0
  }

  /** Append `address` to the comment on the chunk with `key`, as its own paragraph. */
  attachArtifact(key: string, quote: string, address: string): void {
    const old = this.comments.get(key)
    const text = old ? `${old.text}\n\n${address}` : address
    this.comments.save(key, quote, text, old?.pasted)
    this.revealNext = true
  }

  /**
   * Compose the comment on the focused chunk in `editor`, turning focus on
   * first if needed. The editor starts from the last unsaved text on the
   * chunk, else its saved comment. Submitting saves; empty text deletes.
   */
  comment(editor: CommentEditor): boolean {
    if (this.userView()) return false
    if (!this.focus) this.toggleFocus()
    const chunk = this.cache?.chunks[this.current]
    if (!chunk) return false
    const { key, quote } = chunk
    editor.setText(this.comments.draft(key))
    editor.focused = true
    editor.onSubmit = (text) => {
      this.comments.save(key, quote, text, this.composer?.pasted)
      editor.focused = false
      this.composer = undefined
      this.composeRows = 0
      this.revealNext = true
    }
    this.composer = { editor, key, pasted: this.comments.get(key)?.pasted ?? false }
    return true
  }

  /**
   * Forward input to the comment editor; alt+enter inserts a newline in any
   * key encoding. A bracketed paste marks the comment as pasted.
   */
  composeInput(data: string): void {
    if (this.composer && data.includes(PASTE_START)) this.composer.pasted = true
    if (matchesKey(data, "alt+enter")) this.composer?.editor.insertTextAtCursor("\n")
    else this.composer?.editor.handleInput(data)
  }

  /** Stop composing without saving, keeping the unsaved text for the next compose. */
  cancelComment(): void {
    if (!this.composer) return
    const { editor, key } = this.composer
    this.comments.discard(key, editor.getExpandedText())
    editor.focused = false
    this.composer = undefined
    this.composeRows = 0
  }

  /** Delete the comment on the focused chunk. */
  deleteComment(): void {
    if (this.userView()) return
    const chunk = this.focus ? this.cache?.chunks[this.current] : undefined
    if (chunk) this.comments.remove(chunk.key)
  }

  private focusedComment(): boolean {
    const chunk = this.focus ? this.cache?.chunks[this.current] : undefined
    return chunk !== undefined && this.comments.get(chunk.key) !== undefined
  }

  /**
   * Scroll a page; in focus mode, a focused chunk scrolled out of view hands
   * focus to the first chunk in view (paging down) or the last (paging up).
   */
  page(direction: 1 | -1): void {
    this.scroll(direction * Math.max(1, this.viewport() - 1))
    const chunks = this.cache?.chunks ?? []
    if (!this.focus || chunks.length === 0) return
    const first = this.offset
    const last = this.offset + this.viewport() - 1
    const inView = (c: { start: number; end: number }) => c.end >= first && c.start <= last
    const focused = chunks[this.current]
    if (focused && inView(focused)) return
    const index = direction > 0 ? chunks.findIndex(inView) : chunks.findLastIndex(inView)
    if (index >= 0) this.current = index
  }

  /** Scroll to the top, focusing the first chunk in focus mode. */
  top(): void {
    this.pin = 0
    this.offset = 0
    if (this.focus) this.current = 0
  }

  /** Scroll to the bottom, focusing the last chunk in focus mode. */
  bottom(): void {
    this.pin = 0
    this.offset = this.maxOffset()
    if (this.focus) this.current = Math.max(0, (this.cache?.chunks.length ?? 0) - 1)
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - CHROME_X)
    const { lines: body, owner, lead, chunks, note } = this.body(inner)
    const editor = this.composer?.editor.render(inner) ?? this.promptLines(inner)
    this.composeRows = editor.length
    if (this.composer || this.prompt || this.revealNext) this.reveal()
    this.revealNext = false
    this.revealNote = false
    const height = this.pin > 0 ? this.viewport() : Math.min(body.length, this.viewport())
    this.offset = Math.min(this.offset, this.maxOffset())
    const shown = body.slice(this.offset, this.offset + height)
    while (shown.length < height) shown.push("")

    const n = this.messages.length
    const mode = this.userView()
      ? "your message"
      : this.questions
      ? "QUESTIONS"
      : n === 0 ? "no reply text" : n === 1 ? "1 message" : this.all ? `all ${n} messages` : `last of ${n} messages`
    const chunk = this.focus && chunks.length > 0 ? ` · chunk ${this.current + 1}/${chunks.length}` : ""
    const count = this.comments.size
    const notes = (count > 0 ? ` · ${count} comment${count === 1 ? "" : "s"}` : "") +
      (this.comments.note() ? " · note" : "")
    const asked = this.questionCount()
    const questions = asked > 0 ? ` · ${asked} question${asked === 1 ? "" : "s"}` : ""
    const head = ` ${this.turnLabel()} · ${mode}${chunk}${questions}${notes}${this.running ? " · snapshot" : ""} `
    const scrolls = body.length > height || this.offset > 0
    const foot = this.footer(width, scrolls ? `${this.offset + 1}-${Math.min(body.length, this.offset + height)}/${body.length}` : "")

    const border = (s: string) => t.fg("borderMuted", s)
    const top = border("╭─") + t.fg("accent", t.bold(head)) +
      border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) +
      t.fg("dim", foot) + border("─╯")
    const pad = " ".repeat(PAD_X)
    const row = (s: string, dim = false, keep = "") => {
      const cut = truncateToWidth(s, inner, "…")
      const fill = " ".repeat(Math.max(0, inner - visibleWidth(cut)))
      const kept = keep !== "" && cut.startsWith(keep)
      const text = !dim ? cut : kept ? keep + (cut.length > keep.length ? faint(cut.slice(keep.length)) : "") : faint(cut)
      return border("│") + pad + text + fill + pad + border("│")
    }
    const dimmed = (i: number) =>
      this.focus && i < body.length && (note < 0 || i < note) && owner[i] !== this.current && body[i]!.trim() !== "" && body[i] !== lead[i]
    const rows = shown.map((line, i) => row(line, dimmed(this.offset + i), lead[this.offset + i]))
    const composed = editor.map((line) => border("│") + pad + line + pad + border("│"))
    const blank = Array(this.padY()).fill(row(""))
    return [top, ...blank, ...rows, ...composed, ...blank, bottom].map((l) => truncateToWidth(l, width))
  }

  private promptLines(width: number): string[] {
    const p = this.prompt
    if (!p) return []
    const t = this.theme
    const fit = (s: string) => {
      const cut = truncateToWidth(s, width, "…")
      return cut + " ".repeat(Math.max(0, width - visibleWidth(cut)))
    }
    const rule = fit(t.fg("borderMuted", "─".repeat(width)))
    const type = ARTIFACT_TYPES[p.typeIndex]!
    if (p.step === "type") {
      const types = ARTIFACT_TYPES.map((x, i) => (i === p.typeIndex ? t.fg("accent", t.bold(`[${x}]`)) : ` ${x} `)).join(" ")
      return [rule, fit(`${t.fg("muted", "artifact type:")} ${types}`)]
    }
    const name = artifactFilename(p.input.getValue(), true, type !== "tmp")
    const below = p.error !== "" ? t.fg("error", p.error) : name ? t.fg("dim", `-> ${type}/${name}`) : ""
    return [rule, fit(t.fg("muted", `${type} name:`)), fit(p.input.render(width)[0] ?? ""), fit(below)]
  }

  private turnLabel(): string {
    const p = this.position
    if (!p) return "latest turn"
    if (p.total < 2) return p.latest ? "latest turn" : "turn"
    return `${p.latest ? "latest turn" : "turn"} ${p.index + 1}/${p.total}`
  }

  private footer(width: number, position: string): string {
    const n = this.messages.length
    const turns = (this.position?.total ?? 1) > 1
    const scrolls = position !== ""
    if (this.flash !== "" && !this.composer && !this.prompt) return ` ${truncateToWidth(this.flash, Math.max(1, width - 6), "…")} `
    const chunk = this.focus && (this.cache?.chunks.length ?? 0) > 0
    const agent = !this.userView()
    const commentable = chunk && agent
    const hints: [string, number][] = this.prompt
      ? this.prompt.step === "type"
        ? [["←→ type", 9], ["enter next", 9], ["esc cancel", 9]]
        : [["enter edit", 9], ["esc back", 9]]
      : this.composer
      ? [["enter save", 9], ["alt+enter newline", 1], ["esc cancel", 9]]
      : [
          [position, 2],
          [turns ? "←→ turn" : "", 7],
          [`${VIEW_KEY} ${agent ? "you" : "agent"}`, 0.9],
          [n > 1 && agent && !this.questions ? `${MODE_KEY} ${this.all ? "last" : "all"}` : "", 4],
          [this.questions ? `${QUESTIONS_KEY} full` : this.followed ? `${QUESTIONS_KEY} back` : this.questionCount() > 0 ? `${QUESTIONS_KEY} questions` : "", 7],
          [this.linkable() ? `${LINK_KEY} ${this.questions ? "link" : "next link"}` : "", 7],
          [this.speakable && agent ? (this.focus ? "s speak chunk" : "s speak") : "", 3],
          [`${FOCUS_KEY} ${this.focus ? "unfocus" : "focus"}`, 9],
          [chunk ? `${COPY_KEY} copy` : "", 1],
          [commentable ? `${COMMENT_KEY} comment` : "", 9],
          [commentable ? `${ARTIFACT_KEY} artifact` : "", 0.9],
          [agent && this.focusedComment() ? `${DELETE_KEY} delete` : "", 9],
          [agent ? `${NOTE_KEY} note` : "", 0.75],
          [agent && (this.comments.size > 0 || this.comments.note()) ? `${REPLY_KEY} reply` : "", 9],
          [chunk ? "↑↓ chunk" : scrolls ? "↑↓" : "", 5],
          [chunk ? `${TOP_KEY} top` : "", 1],
          [this.headingsInView() ? "ctrl+↑↓ heading" : "", 3],
          [this.commentsInView() ? `${NEXT_COMMENT_KEY}${PREV_COMMENT_KEY} comment` : "", 3],
          [scrolls ? "pgup pgdn g G" : "", 1],
          [`${EDITOR_KEY} editor`, 0.5],
          [this.focus || scrolls ? "esc" : "esc close", 6],
        ]
    let foot = ""
    for (const drop of [0, 0.5, 0.75, 0.9, 1, 2, 3, 4, 5, 6, 7, 8]) {
      foot = ` ${hints.filter(([h, keep]) => h !== "" && keep > drop).map(([h]) => h).join(" · ")} `
      if (visibleWidth(foot) <= width - 4) break
    }
    return foot
  }
}
