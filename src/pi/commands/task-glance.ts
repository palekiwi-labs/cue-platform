import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { TaskGlance } from "../task-glance/glance"
import { SAMPLE_CONTEXT, SAMPLE_TASKS } from "../task-glance/sample"
import type { GlanceTask } from "../task-glance/tasks"
import { MARGIN_Y, readerWidth } from "../turn-reader/reader"

/** Glance key that cycles where refs are shown. */
export const REFS_KEY = "r"
/** Glance key that hides or shows complete and closed tasks. */
export const DONE_KEY = "d"

/** Open the compact task list of `context` on `tasks`; sample data until it reads the store. */
export async function openTaskGlance(ctx: ExtensionContext, context = SAMPLE_CONTEXT, tasks: GlanceTask[] = SAMPLE_TASKS): Promise<void> {
  if (!ctx.hasUI) return
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const back = showBackdrop(tui)
      const glance = new TaskGlance(theme, () => tui.terminal.rows, context, tasks)
      return {
        render: (width: number) => glance.render(width),
        invalidate: () => glance.invalidate(),
        handleInput(data: string) {
          glance.clearFlash()
          if (kb.matches(data, "tui.select.up") || data === "k") glance.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") glance.move(1)
          else if (matchesKey(data, "home") || data === "g") glance.top()
          else if (matchesKey(data, "end") || data === "G") glance.bottom()
          else if (data === REFS_KEY) glance.cycleRefs()
          else if (data === DONE_KEY) glance.toggleDone()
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

export function registerTaskGlance(pi: ExtensionAPI): void {
  pi.registerCommand("cue:tasks", {
    description: "Glance at the tasks of a context (sample data)",
    handler: async (_args, ctx) => openTaskGlance(ctx),
  })
}
