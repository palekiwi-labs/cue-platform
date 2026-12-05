import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { dropBackdrop, releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { ALL_KEY, TurnPager } from "../message-reader/pager"
import { branchTurns } from "../turn-reader/latest-turn"
import { MARGIN_Y, readerWidth } from "../turn-reader/reader"
import { openTurnReader, type TurnSpeaker } from "./turn-reader"

/** Open the message reader on the latest turn. */
export const MESSAGES_SHORTCUT = "ctrl+p"
/** Message reader key that opens the turn reader on the shown turn. */
export const READ_TURN_KEY = "enter"

let speaker: TurnSpeaker | undefined

/** Open the popup showing the current branch one turn at a time. */
export async function openMessageReader(ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI) return
  const branch = ctx.sessionManager.getBranch() as Parameters<typeof branchTurns>[0]
  const turns = branchTurns(branch)
  if (turns.length === 0) {
    dropBackdrop()
    ctx.ui.notify("No messages in the session yet", "info")
    return
  }
  let readTurn: string | undefined
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const backdrop = showBackdrop(tui)
      const pager = new TurnPager(theme, () => tui.terminal.rows, turns)
      const close = () => {
        releaseBackdrop(backdrop, readTurn !== undefined)
        done()
      }
      return {
        render: (width: number) => pager.render(width),
        invalidate: () => pager.invalidate(),
        handleInput(data: string) {
          pager.clearFlash()
          if (matchesKey(data, "left") || data === "h") pager.go(-1)
          else if (matchesKey(data, "right") || data === "l") pager.go(1)
          else if (matchesKey(data, "home") || data === "g") pager.first()
          else if (matchesKey(data, "end") || data === "G") pager.last()
          else if (data === ALL_KEY) pager.toggleAll()
          else if (matchesKey(data, READ_TURN_KEY)) {
            const turn = pager.current()
            if (turn && turn.texts.length > 0) {
              readTurn = turn.key
              return close()
            }
            pager.showFlash("no reply text to read in this turn")
          }
          else if (kb.matches(data, "tui.select.cancel") || data === "q") return close()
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
  if (readTurn !== undefined) await openTurnReader(ctx, speaker, undefined, readTurn)
}

export function registerMessageReader(pi: ExtensionAPI, turnSpeaker?: TurnSpeaker): void {
  speaker = turnSpeaker
  pi.registerCommand("cue:messages", {
    description: "Page through the turns of the session, one at a time",
    handler: async (_args, ctx) => openMessageReader(ctx),
  })
  pi.registerShortcut(MESSAGES_SHORTCUT, {
    description: "Page through the turns of the session, one at a time",
    handler: async (ctx) => openMessageReader(ctx),
  })
}
