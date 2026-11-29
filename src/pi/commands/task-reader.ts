import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { currentContext } from "../lib/current-context"
import { currentTask } from "../lib/session-task"
import { TaskReader } from "../task-reader/reader"
import { contextTasks } from "../task-reader/tasks"
import type { StoreArtifact } from "../task-graph/graph"
import { loadArtifacts } from "../task-graph/load"
import { applySessionTask } from "../tools/cue-session-task"
import { MARGIN_Y, readerWidth } from "../turn-reader/reader"
import { storeRoot } from "./cue-browser"

/** Reader key that switches between the task list and the task details. */
export const VIEW_KEY = "tab"
/** Reader key that sets the highlighted task as the session's active task. */
export const LINK_KEY = "l"

/** Loads the artifacts the reader builds task graphs from. */
export type ArtifactLoader = (cwd: string, context: string) => Promise<StoreArtifact[]>

/** Sets the session's active task; resolves to the message to flash. */
export type TaskLinker = (ctx: ExtensionContext, address: string) => Promise<string>

interface ReaderDeps {
  load: ArtifactLoader
  link: TaskLinker
}

let deps: ReaderDeps | undefined

/** Open the task reader on the session's linked context. */
export async function openTaskReader(ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI || !deps) return
  const { load, link } = deps
  const context = currentContext(ctx.sessionManager.getBranch())
  if (!context) {
    ctx.ui.notify("cue: link a context first", "warning")
    return
  }
  const artifacts = await load(ctx.cwd, context)
  const tasks = contextTasks(artifacts, context)
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const back = showBackdrop(tui)
      const active = () => currentTask(ctx.sessionManager.getBranch())
      const reader = new TaskReader(theme, () => tui.terminal.rows, context, tasks, artifacts, active())
      return {
        render: (width: number) => reader.render(width),
        invalidate: () => reader.invalidate(),
        handleInput(data: string) {
          reader.clearFlash()
          const task = reader.current()
          if (kb.matches(data, "tui.select.up") || data === "k") reader.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") reader.move(1)
          else if (matchesKey(data, "home") || data === "g") reader.top()
          else if (matchesKey(data, "end") || data === "G") reader.bottom()
          else if (data === "K") reader.scrollDetails(-5)
          else if (data === "J") reader.scrollDetails(5)
          else if (matchesKey(data, VIEW_KEY)) reader.toggleView()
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
): void {
  deps = { load, link }
  pi.registerCommand("cue:tasks", {
    description: "Read the tasks of the linked context",
    handler: async (_args, ctx) => openTaskReader(ctx),
  })
}
