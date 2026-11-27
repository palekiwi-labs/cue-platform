import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { commandText, trailTurns } from "../trail-reader/calls"
import {
  COPY_COMMAND_KEY,
  COPY_OUTPUT_KEY,
  ERRORS_KEY,
  MARGIN_X,
  MARGIN_Y,
  NEXT_TURN_KEY,
  PREV_TURN_KEY,
  TrailReader,
} from "../trail-reader/reader"

/** Open the trail reader on the latest turn with tool calls. */
export const TRAIL_SHORTCUT = "alt+r"

/** Writes text to the system clipboard; rejects when no clipboard route works. */
export type ClipboardWriter = (text: string) => Promise<void>

async function copyWith(ctx: ExtensionContext, copy: ClipboardWriter, text: string, what: string): Promise<string> {
  try {
    await copy(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    ctx.ui.notify(`Could not copy the ${what}: ${reason}`, "error")
    return `copy failed: ${reason}`
  }
  return `copied the ${what}`
}

export async function openTrailReader(ctx: ExtensionContext, copy: ClipboardWriter = copyToClipboard): Promise<void> {
  if (!ctx.hasUI) return
  const branch = ctx.sessionManager.getBranch() as Parameters<typeof trailTurns>[0]
  const turns = trailTurns(branch).filter((t) => t.calls.length > 0)
  if (turns.length === 0) {
    ctx.ui.notify("No tool calls in the session yet", "info")
    return
  }
  let at = turns.length - 1
  const position = () => ({ index: at, total: turns.length, latest: turns[at]!.latest })
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const backdrop = tui.showOverlay(
        { render: (width) => Array(tui.terminal.rows).fill(" ".repeat(width)), invalidate: () => {} },
        { anchor: "top-left", width: "100%", maxHeight: "100%", nonCapturing: true },
      )
      const reader = new TrailReader(theme, () => tui.terminal.rows, position(), turns[at]!.calls)
      const go = (direction: 1 | -1) => {
        const next = at + direction
        if (next < 0) return reader.showFlash("already at the first turn")
        if (next >= turns.length) return reader.showFlash("already at the latest turn")
        at = next
        reader.showTurn(turns[at]!.calls, position())
      }
      const close = () => {
        backdrop.hide()
        done()
      }
      const copyOut = (text: string | undefined, what: string) => {
        if (text === undefined) return reader.showFlash(`no ${what} to copy`)
        void copyWith(ctx, copy, text, what).then((flash) => {
          reader.showFlash(flash)
          tui.requestRender()
        })
      }
      return {
        render: (width) => reader.render(width),
        invalidate: () => reader.invalidate(),
        handleInput(data: string) {
          reader.clearFlash()
          const call = reader.current()
          if (matchesKey(data, PREV_TURN_KEY)) go(-1)
          else if (matchesKey(data, NEXT_TURN_KEY)) go(1)
          else if (kb.matches(data, "tui.select.up") || data === "k") reader.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") reader.move(1)
          else if (data === "K" || kb.matches(data, "tui.select.pageUp")) reader.scrollDetail(-5)
          else if (data === "J" || kb.matches(data, "tui.select.pageDown") || data === " ") reader.scrollDetail(5)
          else if (matchesKey(data, "home") || data === "g") reader.top()
          else if (matchesKey(data, "end") || data === "G") reader.bottom()
          else if (data === ERRORS_KEY) reader.toggleErrors()
          else if (data === COPY_COMMAND_KEY) copyOut(call && commandText(call), "call")
          else if (data === COPY_OUTPUT_KEY) copyOut(call?.output, "output")
          else if (kb.matches(data, "tui.select.cancel") || matchesKey(data, TRAIL_SHORTCUT) || data === "q") {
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
        width: Math.max(20, (process.stdout.columns || 80) - 2 * MARGIN_X),
        margin: { top: MARGIN_Y, bottom: MARGIN_Y },
      }),
    },
  )
}

export function registerTrailReader(pi: ExtensionAPI): void {
  pi.registerCommand("cue:trail", {
    description: "Read the tool calls of the latest turn",
    handler: async (_args, ctx) => openTrailReader(ctx),
  })
  pi.registerShortcut(TRAIL_SHORTCUT, {
    description: "Read the tool calls of the latest turn",
    handler: async (ctx) => openTrailReader(ctx),
  })
}
