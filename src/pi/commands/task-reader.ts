import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { currentContext } from "../lib/current-context"
import { currentTask } from "../lib/session-task"
import { TaskReader } from "../task-reader/reader"
import { contextTasks } from "../task-reader/tasks"
import type { StoreArtifact } from "../task-graph/graph"
import { loadArtifacts } from "../task-graph/load"
import { applySessionTask } from "../tools/cue-session-task"
import { describeResult, type MutationResult, type PickedField, updateField } from "../lib/mutations"
import { MARGIN_Y, readerWidth } from "../turn-reader/reader"
import { join } from "node:path"
import { editInTerminal, newSession, storeRoot } from "./cue-browser"
import { defaultTarget, type Target } from "../lib/default-target"
import { currentWorkdir } from "../lib/session-workdir"
import { registerMainViewKey } from "../lib/main-view-keys"

/** Reader key that switches between the task list and the task details. */
export const VIEW_KEY = "tab"
/** Reader key that sets the highlighted task as the session's active task. */
export const LINK_KEY = "l"
/** Reader key that opens the highlighted task or linked artifact in $EDITOR. */
export const EDIT_KEY = "e"
/** Reader key that opens the status picker for the highlighted task. */
export const STATUS_KEY = "S"
/** Reader key that opens the priority picker for the highlighted task. */
export const PRIORITY_KEY = "P"
/** Reader key that starts a new session on the highlighted task. */
export const SESSION_KEY = "s"
/** Reader key that switches where `s` starts a session: here or a tmux window. */
export const TARGET_KEY = "ctrl+t"
/** Reader key that copies the canonical address of the highlighted task or link. */
export const COPY_KEY = "y"
/** Reader key that folds every status section, or unfolds them all. */
export const FOLD_ALL_KEY = "z"
/** Open the task reader. */
export const TASKS_SHORTCUT = "alt+t"

/** Store-relative path of a link target: a context opens its context.md. */
export function linkPath(address: string, type: string): string {
  return type === "context" ? `${address}/context.md` : address
}

/** Loads the artifacts the reader builds task graphs from. */
export type ArtifactLoader = (cwd: string, context: string) => Promise<StoreArtifact[]>

/** Sets the session's active task; resolves to the message to flash. */
export type TaskLinker = (ctx: ExtensionContext, address: string) => Promise<string>

/** Sets a task's status or priority; resolves to what cue applied or its error. */
export type FieldSetter = (cwd: string, address: string, field: PickedField, value: string) => Promise<MutationResult>

/** Starts a new session on a task; resolves to an error message, if any, and whether it ran in tmux. */
export type SessionStarter = (ctx: ExtensionContext, task: string, target: Target) => string | undefined

/** Writes text to the system clipboard; rejects when no clipboard route works. */
export type ClipboardWriter = (text: string) => Promise<void>

/** Copy a canonical address to the clipboard; resolves to the message to flash. */
export async function copyAddress(address: string, copy: ClipboardWriter): Promise<string> {
  try {
    await copy(address)
    return `copied ${address}`
  } catch (e) {
    return `copy failed: ${e instanceof Error ? e.message : String(e)}`
  }
}

interface ReaderDeps {
  load: ArtifactLoader
  link: TaskLinker
  setField: FieldSetter
  start: SessionStarter
  copy: ClipboardWriter
}

let deps: ReaderDeps | undefined

/** Open the task reader on the session's linked context. */
export async function openTaskReader(ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI || !deps) return
  const { load, link, setField, start, copy } = deps
  const context = currentContext(ctx.sessionManager.getBranch())
  if (!context) {
    ctx.ui.notify("cue: link a context first", "warning")
    return
  }
  const artifacts = await load(currentWorkdir(ctx), context)
  const tasks = contextTasks(artifacts, context)
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const back = showBackdrop(tui)
      const active = () => currentTask(ctx.sessionManager.getBranch())
      const target = defaultTarget(ctx.sessionManager.getEntries())
      const reader = new TaskReader(theme, () => tui.terminal.rows, context, tasks, artifacts, active(), target)
      return {
        render: (width: number) => reader.render(width),
        invalidate: () => reader.invalidate(),
        handleInput(data: string) {
          reader.clearFlash()
          const task = reader.current()
          if (reader.isPicking()) {
            if (kb.matches(data, "tui.select.up") || data === "k") reader.movePicker(-1)
            else if (kb.matches(data, "tui.select.down") || data === "j") reader.movePicker(1)
            else if (kb.matches(data, "tui.select.cancel") || data === "q") reader.closePicker(false)
            else if (kb.matches(data, "tui.select.confirm") && task) {
              const field = reader.pickedField()
              const value = reader.closePicker(true)!
              if (value === task[field]) reader.showFlash("unchanged")
              else {
                void setField(currentWorkdir(ctx), task.address, field, value).then(async (r) => {
                  if (!("error" in r)) {
                    const fresh = await load(currentWorkdir(ctx), context)
                    reader.reload(contextTasks(fresh, context), fresh)
                  }
                  reader.showFlash(describeResult(r))
                  tui.requestRender()
                })
              }
            }
            tui.requestRender()
            return
          }
          const details = reader.view() === "details"
          const step = details ? (d: number) => reader.moveLink(d) : (d: number) => reader.move(d)
          if (kb.matches(data, "tui.select.up") || data === "k") step(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") step(1)
          else if (details && matchesKey(data, "left")) reader.moveTask(-1)
          else if (details && matchesKey(data, "right")) reader.moveTask(1)
          else if (!details && matchesKey(data, "left")) reader.close()
          else if (!details && matchesKey(data, "right")) reader.open()
          else if (!details && (data === " " || (reader.onSection() && kb.matches(data, "tui.select.confirm")))) reader.toggleFold()
          else if (!details && data === FOLD_ALL_KEY) reader.toggleAll()
          else if (matchesKey(data, "home") || data === "g") details ? reader.moveLink(-Infinity) : reader.top()
          else if (matchesKey(data, "end") || data === "G") details ? reader.moveLink(Infinity) : reader.bottom()
          else if (matchesKey(data, VIEW_KEY)) reader.toggleView()
          else if (data === STATUS_KEY) reader.openPicker("status")
          else if (data === PRIORITY_KEY) reader.openPicker("priority")
          else if (data === SESSION_KEY && task) {
            const error = start(ctx, task.address, reader.sessionTarget())
            if (error) reader.showFlash(error)
            else if (reader.sessionTarget() === "here") {
              releaseBackdrop(back, false)
              return done()
            } else reader.showFlash(`started a session on ${task.name} in tmux`)
          }
          else if (matchesKey(data, TARGET_KEY)) reader.toggleTarget()
          else if (data === COPY_KEY) {
            const address = (details ? reader.currentLink() : task)?.address
            if (address) void copyAddress(address, copy).then((flash) => {
              reader.showFlash(flash)
              tui.requestRender()
            })
          }
          else if (data === EDIT_KEY) {
            const link = details ? reader.currentLink() : undefined
            if (details && link && !link.known) reader.showFlash(`not found: ${link.name}`)
            else {
              const rel = link ? linkPath(link.address, link.type) : task?.address
              if (rel) {
                void editInTerminal(tui, join(storeRoot(currentWorkdir(ctx)), rel))
                return
              }
            }
          }
          else if (data === LINK_KEY && task) {
            if (task.address === active()) reader.showFlash("already the active task")
            else {
              void link(ctx, task.address).then((flash) => {
                reader.setActive(active())
                reader.showFlash(flash)
                tui.requestRender()
              })
            }
          }
          else if (kb.matches(data, "tui.select.cancel") || data === "q") {
            releaseBackdrop(back, false)
            return done()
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
}

export function registerTaskReader(
  pi: ExtensionAPI,
  load: ArtifactLoader = (cwd, context) => loadArtifacts(cwd, storeRoot(cwd), context),
  link: TaskLinker = async (ctx, address) => {
    try {
      await applySessionTask(pi, ctx, address)
      return `active task: ${address.split("/").pop()!.replace(/\.md$/, "")}`
    } catch (e) {
      return `could not set the task: ${e instanceof Error ? e.message : String(e)}`
    }
  },
  setField: FieldSetter = (cwd, address, field, value) => updateField(cwd, address, field, value),
  start: SessionStarter = (ctx, task, target) =>
    newSession(pi, ctx, task.split("/").slice(0, 3).join("/"), target, undefined, task),
  copy: ClipboardWriter = copyToClipboard,
): void {
  deps = { load, link, setField, start, copy }
  pi.registerCommand("cue:tasks", {
    description: "Read the tasks of the linked context",
    handler: async (_args, ctx) => openTaskReader(ctx),
  })
  pi.registerShortcut(TASKS_SHORTCUT, {
    description: "Read the tasks of the linked context",
    handler: (ctx) => openTaskReader(ctx),
  })
  registerMainViewKey({ key: "shift+t", label: "tasks", group: "view", run: (ctx) => openTaskReader(ctx) })
}
