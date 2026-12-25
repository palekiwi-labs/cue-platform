import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionContext,
  getMarkdownTheme,
  getSelectListTheme,
} from "@earendil-works/pi-coding-agent"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { Editor, Input, matchesKey } from "@earendil-works/pi-tui"
import { currentContext } from "../lib/current-context"
import { storeRoot } from "../lib/store-root"
import { copyText } from "../turn-reader/chunks"
import { appendReply, replyText, TurnComments } from "../turn-reader/comments"
import { editExternally, editorCommand, type EditOutcome, turnMarkdown } from "../turn-reader/external-editor"
import { branchTurns, type ReaderMessage } from "../turn-reader/latest-turn"
import {
  ARTIFACT_KEY,
  type ArtifactRequest,
  COMMENT_KEY,
  COPY_KEY,
  DELETE_KEY,
  EDITOR_KEY,
  FOCUS_KEY,
  LINK_KEY,
  MARGIN_Y,
  MODE_KEY,
  NEXT_COMMENT_KEY,
  NEXT_HEADING_KEY,
  NEXT_TURN_KEY,
  NOTE_KEY,
  PREV_COMMENT_KEY,
  PREV_HEADING_KEY,
  PREV_TURN_KEY,
  QUESTIONS_KEY,
  type ReaderSpot,
  readerWidth,
  REPLY_KEY,
  TOP_KEY,
  TurnReader,
} from "../turn-reader/reader"
import type { SpeakResult, Speech } from "../speech"
import { dropBackdrop, releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { currentWorkdir } from "../lib/session-workdir"
import { registerMainViewKey } from "../lib/main-view-keys"

/** Open the turn reader on the latest turn. */
export const READER_SHORTCUT = "ctrl+u"
/** Reader key that speaks the focused chunk in focus mode, else the displayed text. */
export const READER_SPEAK_KEY = "s"

export type TurnSpeaker = Pick<Speech, "request">

export type SpeakNotes = Record<SpeakResult, [string, "info" | "warning"]>

/** Notifications for each speech request outcome, given what is spoken. */
export function speakNotes(subject: string): SpeakNotes {
  return {
    sent: [`Speaking ${subject}`, "info"],
    busy: ["Speech request refused while the agent is running", "warning"],
    unavailable: ["Speech is only available in the TUI", "warning"],
    empty: [`Nothing to speak in ${subject}`, "info"],
  }
}

const SPEAK_NOTES = speakNotes("the latest turn")
const SPEAK_TURN_NOTES = speakNotes("the turn")
const SPEAK_CHUNK_NOTES = speakNotes("the focused chunk")

let live: ReaderMessage | undefined

/** Opens another view on the turn with `key`; the reader closes first. */
export type TurnSwitch = (ctx: ExtensionContext, key: string) => Promise<void>

/** Reader key that switches to the view set with `setReaderTab`. */
export const READER_TAB_KEY = "tab"

let tabTarget: TurnSwitch | undefined

/** Set the view the reader's tab key switches to. */
export function setReaderTab(target: TurnSwitch | undefined): void {
  tabTarget = target
}

/**
 * Index into `turns` of the turn with `key`, else of the nearest turn before
 * it in `all`, else the last turn. `turns` is a subsequence of `all`.
 */
export function nearestTurn(turns: readonly { key: string }[], all: readonly { key: string }[], key?: string): number {
  if (key === undefined) return turns.length - 1
  const at = all.findIndex((t) => t.key === key)
  if (at < 0) return turns.length - 1
  const wanted = new Set(all.slice(0, at + 1).map((t) => t.key))
  for (let i = turns.length - 1; i >= 0; i--) if (wanted.has(turns[i]!.key)) return i
  return 0
}

const spots = new Map<string, ReaderSpot>()

/** Forget where each turn's reader was left. */
export function resetReaderSpots(): void {
  spots.clear()
}

const drafts = new Map<string, TurnComments>()

function turnComments(key: string): TurnComments {
  let comments = drafts.get(key)
  if (!comments) drafts.set(key, (comments = new TurnComments()))
  return comments
}

/**
 * Append the reply built from `comments` and the note to the editor text. On
 * success they are cleared. Without either nothing happens; on failure they
 * are kept. Both return false.
 */
export function insertReply(ctx: ExtensionContext, comments: TurnComments): boolean {
  const reply = replyText(comments)
  if (reply === "") return false
  const n = comments.size
  const note = comments.note() !== undefined
  try {
    const text = appendReply(ctx.ui.getEditorText(), reply)
    ctx.ui.setEditorText(text)
    if (ctx.ui.getEditorText() !== text) throw new Error("the editor did not take the text")
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    ctx.ui.notify(`Could not insert comments (${reason}); drafts kept`, "error")
    return false
  }
  comments.clear()
  const what = [n > 0 ? `${n} comment${n === 1 ? "" : "s"}` : "", note ? "the note" : ""].filter((w) => w !== "")
  ctx.ui.notify(`Inserted ${what.join(" and ")} into the editor`, "info")
  return true
}

/** Writes text to the system clipboard; rejects when no clipboard route works. */
export type ClipboardWriter = (text: string) => Promise<void>

/**
 * Copy the focused chunk's source to the clipboard and report the outcome.
 * Resolves to the short outcome the reader shows in its footer.
 */
export async function copyChunk(ctx: ExtensionContext, text: string, copy: ClipboardWriter): Promise<string> {
  try {
    await copy(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    ctx.ui.notify(`Could not copy the focused chunk: ${reason}`, "error")
    return `copy failed: ${reason}`
  }
  ctx.ui.notify("Copied the focused chunk", "info")
  return "copied"
}

/** Edits text in the external editor while the TUI is suspended, in a temp file named `name`. */
export type TurnEditor = (content: string, name?: string) => Promise<EditOutcome>

let edit: TurnEditor = (content, name) => editExternally(editorCommand(undefined), content, undefined, name)

/** Replace how the reader edits a turn externally; returns the previous editor. */
export function setTurnEditor(next: TurnEditor): TurnEditor {
  const previous = edit
  edit = next
  return previous
}

/** Creates an artifact in the cue context `context`, running cue in `cwd`; resolves to its canonical address. */
export type ArtifactWriter = (
  cwd: string,
  context: string,
  type: ArtifactRequest["type"],
  filename: string,
  content: string,
) => Promise<{ address: string } | { error: string }>

let writeArtifact: ArtifactWriter = async () => ({ error: "artifacts are not available" })

/** Replace how the reader creates artifacts; returns the previous writer. */
export function setArtifactWriter(next: ArtifactWriter): ArtifactWriter {
  const previous = writeArtifact
  writeArtifact = next
  return previous
}

/** An artifact writer running `cue add` through `exec`, with the content in a temp file. */
export function cueArtifactWriter(pi: Pick<ExtensionAPI, "exec">): ArtifactWriter {
  return async (cwd, context, type, filename, content) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-artifact-"))
    try {
      const file = join(dir, "content")
      writeFileSync(file, content + "\n", "utf-8")
      const status = type === "task" || type === "plan" ? ["-f", "status=open"] : []
      const r = await pi.exec("cue", ["add", "--type", type, "--context", context, ...status, "--file", file, filename], { cwd })
      const path = r.stdout.trim().split("\n").pop() ?? ""
      if (r.code !== 0 || !path.startsWith("/")) {
        return { error: (r.stderr || r.stdout).trim() || `cue add failed (${r.code})` }
      }
      return { address: relative(storeRoot(cwd), path) }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export async function openTurnReader(
  ctx: ExtensionContext,
  speaker?: TurnSpeaker,
  copy: ClipboardWriter = copyToClipboard,
  turnKey?: string,
): Promise<void> {
  if (!ctx.hasUI) return
  const branch = ctx.sessionManager.getBranch() as Parameters<typeof branchTurns>[0]
  const all = branchTurns(branch, live)
  const turns = all.filter((t) => t.texts.length > 0)
  if (turns.length === 0) {
    dropBackdrop()
    ctx.ui.notify("No assistant text in the session yet", "info")
    return
  }
  const running = !ctx.isIdle()
  let at = nearestTurn(turns, all, turnKey)
  let switchTo: string | undefined
  const position = () => ({ index: at, total: turns.length, latest: turns[at]!.latest })
  const shown = () => turns[at]!
  const comments = () => turnComments(shown().key)
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const backdrop = showBackdrop(tui)
      const reader = new TurnReader(
        theme, getMarkdownTheme(), shown().texts, () => tui.terminal.rows, running, !!speaker, comments(),
        position(),
      )
      const remember = () => spots.set(shown().key, reader.spot())
      const recall = () => {
        const spot = spots.get(shown().key)
        if (spot) reader.restore(spot)
      }
      recall()
      const go = (direction: 1 | -1) => {
        const next = at + direction
        if (next < 0) return reader.showFlash("already at the first turn")
        if (next >= turns.length) return reader.showFlash("already at the latest turn")
        remember()
        at = next
        reader.showTurn(shown().texts, comments(), position(), running && shown().latest)
        recall()
      }
      const editorTheme = { borderColor: (s: string) => theme.fg("border", s), selectList: getSelectListTheme() }
      const close = () => {
        remember()
        releaseBackdrop(backdrop, switchTo !== undefined)
        done()
      }
      let editing = false
      const openInEditor = async () => {
        editing = true
        tui.stop()
        let outcome: EditOutcome
        try {
          outcome = await edit(turnMarkdown(reader.shown()))
        } catch (error) {
          outcome = { status: "failed", reason: error instanceof Error ? error.message : String(error) }
        } finally {
          tui.start()
          editing = false
        }
        if (outcome.status === "saved") {
          ctx.ui.setEditorText(appendReply(ctx.ui.getEditorText(), outcome.text))
          ctx.ui.notify("Inserted the edited turn into the editor", "info")
          close()
          return tui.requestRender(true)
        }
        if (outcome.status === "failed") ctx.ui.notify(`Could not edit the turn: ${outcome.reason}`, "error")
        reader.showFlash(outcome.status === "unchanged" ? "no changes" : "edit failed")
        tui.requestRender(true)
      }
      const createArtifact = async (request: ArtifactRequest, context: string) => {
        editing = true
        tui.stop()
        let outcome: EditOutcome
        try {
          outcome = await edit("", request.filename)
        } catch (error) {
          outcome = { status: "failed", reason: error instanceof Error ? error.message : String(error) }
        } finally {
          tui.start()
          editing = false
        }
        if (outcome.status !== "saved" || outcome.text.trim() === "") {
          if (outcome.status === "failed") ctx.ui.notify(`Could not edit the artifact: ${outcome.reason}`, "error")
          reader.showFlash(outcome.status === "failed" ? "edit failed" : "empty, nothing created")
          return tui.requestRender(true)
        }
        const result = await writeArtifact(currentWorkdir(ctx), context, request.type, request.filename, outcome.text)
        if ("error" in result) {
          ctx.ui.notify(`Could not create the artifact: ${result.error}`, "error")
          reader.showFlash("create failed")
        } else {
          reader.attachArtifact(request.key, request.quote, result.address)
          reader.showFlash(`created ${result.address}`)
        }
        tui.requestRender(true)
      }
      return {
        render: (width) => reader.render(width),
        invalidate: () => reader.invalidate(),
        dispose: () => {
          reader.cancelComment()
          reader.closePrompt()
        },
        handleInput(data: string) {
          if (editing) return
          reader.clearFlash()
          if (reader.prompting()) {
            const request = reader.promptInput(data)
            const context = currentContext(ctx.sessionManager.getBranch())
            if (request && context) return void createArtifact(request, context)
          }
          else if (reader.composing()) {
            if (kb.matches(data, "tui.select.cancel")) reader.cancelComment()
            else reader.composeInput(data)
          }
          else if (tabTarget && matchesKey(data, READER_TAB_KEY)) {
            switchTo = shown().key
            return close()
          }
          else if (matchesKey(data, EDITOR_KEY)) return void openInEditor()
          else if (data === ARTIFACT_KEY) {
            if (!currentContext(ctx.sessionManager.getBranch())) reader.showFlash("no linked cue context")
            else reader.artifact(new Input())
          }
          else if (data === COMMENT_KEY) reader.comment(new Editor(tui, editorTheme))
          else if (data === NOTE_KEY) reader.note(new Editor(tui, editorTheme))
          else if (data === DELETE_KEY) reader.deleteComment()
          else if (matchesKey(data, REPLY_KEY)) {
            if (insertReply(ctx, comments())) return close()
          }
          else if (data === PREV_COMMENT_KEY) reader.jumpComment(-1)
          else if (data === NEXT_COMMENT_KEY) reader.jumpComment(1)
          else if (matchesKey(data, PREV_HEADING_KEY)) reader.jumpHeading(-1)
          else if (matchesKey(data, NEXT_HEADING_KEY)) reader.jumpHeading(1)
          else if (matchesKey(data, PREV_TURN_KEY)) go(-1)
          else if (matchesKey(data, NEXT_TURN_KEY)) go(1)
          else if (kb.matches(data, "tui.select.up") || data === "k") reader.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") reader.move(1)
          else if (kb.matches(data, "tui.select.pageUp") || data === "b") reader.page(-1)
          else if (kb.matches(data, "tui.select.pageDown") || data === " ") reader.page(1)
          else if (matchesKey(data, "home") || data === "g") reader.top()
          else if (matchesKey(data, "end") || data === "G") reader.bottom()
          else if (data === TOP_KEY) reader.chunkToTop()
          else if (data === MODE_KEY) reader.toggle()
          else if (data === QUESTIONS_KEY) reader.toggleQuestions()
          else if (data === LINK_KEY) reader.follow()
          else if (data === FOCUS_KEY) reader.toggleFocus()
          else if (data === COPY_KEY) {
            const text = reader.focusedSource()
            if (text !== undefined) {
              void copyChunk(ctx, copyText(text), copy).then((flash) => {
                reader.showFlash(flash)
                tui.requestRender()
              })
            }
          }
          else if (speaker && data === READER_SPEAK_KEY) {
            const notes = reader.focused() ? SPEAK_CHUNK_NOTES : reader.latest() ? SPEAK_NOTES : SPEAK_TURN_NOTES
            const [note, level] = notes[speaker.request(reader.spoken(), ctx)]
            ctx.ui.notify(note, level)
          }
          else if (kb.matches(data, "tui.select.cancel") || matchesKey(data, READER_SHORTCUT) || data === "q") {
            return close()
          }
          tui.requestRender()
        },
      }
    },
    {
      overlay: true,
      overlayOptions: () => ({
        anchor: "center",
        width: readerWidth(process.stdout.columns || 80),
        margin: { top: MARGIN_Y, bottom: MARGIN_Y },
      }),
    },
  )
  if (switchTo !== undefined && tabTarget) await tabTarget(ctx, switchTo)
}

export function registerTurnReader(pi: ExtensionAPI, speaker?: TurnSpeaker): void {
  setTurnEditor((content, name) =>
    editExternally(editorCommand((pi.getSettings() as { externalEditor?: unknown }).externalEditor), content, undefined, name),
  )
  setArtifactWriter(cueArtifactWriter(pi))
  pi.on("message_start", (event) => {
    live = event.message.role === "assistant" ? (event.message as ReaderMessage) : undefined
  })
  pi.on("message_update", (event) => {
    if (event.message.role === "assistant") live = event.message as ReaderMessage
  })
  pi.on("agent_end", () => {
    live = undefined
  })
  pi.registerCommand("cue:read", {
    description: "Read the assistant text of the latest turn",
    handler: async (_args, ctx) => openTurnReader(ctx, speaker),
  })
  pi.registerShortcut(READER_SHORTCUT, {
    description: "Read the latest turn",
    handler: async (ctx) => openTurnReader(ctx, speaker),
  })
  registerMainViewKey({ key: "t", label: "turn reader", group: "view", run: (ctx) => openTurnReader(ctx, speaker) })
}
