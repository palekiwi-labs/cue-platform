import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { dropBackdrop, releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { ALL_KEY, branchMessages, MessageList, TOP_KEY, USER_KEY } from "../message-reader/list"
import { branchTurns } from "../turn-reader/latest-turn"
import { MARGIN_Y, readerWidth } from "../turn-reader/reader"
import { openTurnReader, type TurnSpeaker } from "./turn-reader"

/** Open the message reader on the latest message. */
export const MESSAGES_SHORTCUT = "ctrl+p"
/** Message reader key that opens the turn reader on the selected agent message. */
export const READ_TURN_KEY = "enter"

let speaker: TurnSpeaker | undefined

/** Open the popup of the current branch's user and agent messages. */
export async function openMessageReader(ctx: ExtensionContext): Promise<void> {
  if (!ctx.hasUI) return
  const branch = ctx.sessionManager.getBranch() as Parameters<typeof branchTurns>[0]
  const messages = branchMessages(branchTurns(branch))
  if (messages.length === 0) {
    dropBackdrop()
    ctx.ui.notify("No messages in the session yet", "info")
    return
  }
  let readTurn: string | undefined
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const backdrop = showBackdrop(tui)
      const list = new MessageList(theme, () => tui.terminal.rows, messages)
      const close = () => {
        releaseBackdrop(backdrop, readTurn !== undefined)
        done()
      }
      return {
        render: (width: number) => list.render(width),
        invalidate: () => list.invalidate(),
        handleInput(data: string) {
          list.clearFlash()
          if (kb.matches(data, "tui.select.up") || data === "k") list.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") list.move(1)
          else if (matchesKey(data, "home") || data === "g") list.top()
          else if (matchesKey(data, "end") || data === "G") list.bottom()
          else if (data === ALL_KEY) list.toggleAll()
          else if (data === USER_KEY) list.toggleUser()
          else if (data === TOP_KEY) list.toTop()
          else if (matchesKey(data, READ_TURN_KEY)) {
            const message = list.current()
            if (message?.role === "agent") {
              readTurn = message.key
              return close()
            }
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
    description: "List the user and agent messages of the session",
    handler: async (_args, ctx) => openMessageReader(ctx),
  })
  pi.registerShortcut(MESSAGES_SHORTCUT, {
    description: "List the user and agent messages of the session",
    handler: async (ctx) => openMessageReader(ctx),
  })
}
