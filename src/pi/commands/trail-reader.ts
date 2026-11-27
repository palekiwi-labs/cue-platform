import { copyToClipboard, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { readerWidth } from "../turn-reader/reader"
import { commandText, type TrailTurn, trailTurns } from "../trail-reader/calls"
import { COPY_COMMAND_KEY, COPY_OUTPUT_KEY, ERRORS_KEY, NEXT_TURN_KEY, PREV_TURN_KEY, TrailBrowser } from "../trail-reader/browser"
import { TrailGlance } from "../trail-reader/glance"
import { dropBackdrop, releaseBackdrop, showBackdrop } from "../lib/backdrop"
import { MARGIN_Y } from "../turn-reader/reader"
import { nearestTurn, openTurnReader, READER_TAB_KEY, setReaderTab, type TurnSpeaker } from "./turn-reader"

/** Trail key that opens the full-screen browser on the highlighted call. */
export const BROWSE_KEY = "enter"

/** Writes text to the system clipboard; rejects when no clipboard route works. */
export type ClipboardWriter = (text: string) => Promise<void>

interface TrailDeps {
  copy: ClipboardWriter
  speaker?: TurnSpeaker
}

let deps: TrailDeps = { copy: copyToClipboard }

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

function loadTurns(ctx: ExtensionContext): { all: TrailTurn[]; turns: TrailTurn[] } {
  const all = trailTurns(ctx.sessionManager.getBranch() as Parameters<typeof trailTurns>[0])
  return { all, turns: all.filter((t) => t.calls.length > 0) }
}

type Next = { view: "text"; key: string } | { view: "browse"; key: string; call: number; errors: boolean } | undefined

/**
 * Open the compact trail on the turn with `turnKey`, else on the latest turn
 * with tool calls; `errors` opens it listing only the failed calls.
 */
export async function openTrail(ctx: ExtensionContext, turnKey?: string, callIndex?: number, errors = false): Promise<void> {
  if (!ctx.hasUI) return
  const { all, turns } = loadTurns(ctx)
  if (turns.length === 0) {
    dropBackdrop()
    ctx.ui.notify("No tool calls in the session yet", "info")
    return
  }
  let at = nearestTurn(turns, all, turnKey)
  let next: Next
  const position = () => ({ index: at, total: turns.length, latest: turns[at]!.latest })
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const back = showBackdrop(tui)
      const glance = new TrailGlance(theme, () => tui.terminal.rows, turns[at]!.calls, position(), errors)
      if (callIndex !== undefined && turns[at]!.key === turnKey) glance.select(callIndex)
      const go = (direction: 1 | -1) => {
        const target = at + direction
        if (target < 0) return glance.showFlash("already at the first turn")
        if (target >= turns.length) return glance.showFlash("already at the latest turn")
        at = target
        glance.showTurn(turns[at]!.calls, position())
      }
      const close = () => {
        releaseBackdrop(back, next !== undefined)
        done()
      }
      return {
        render: (width: number) => glance.render(width),
        invalidate: () => glance.invalidate(),
        handleInput(data: string) {
          glance.clearFlash()
          const call = glance.current()
          if (matchesKey(data, PREV_TURN_KEY)) go(-1)
          else if (matchesKey(data, NEXT_TURN_KEY)) go(1)
          else if (kb.matches(data, "tui.select.up") || data === "k") glance.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") glance.move(1)
          else if (matchesKey(data, "home") || data === "g") glance.top()
          else if (matchesKey(data, "end") || data === "G") glance.bottom()
          else if (data === ERRORS_KEY) glance.toggleErrors()
          else if (data === COPY_COMMAND_KEY && call) {
            void copyWith(ctx, deps.copy, commandText(call), "call").then((flash) => {
              glance.showFlash(flash)
              tui.requestRender()
            })
          }
          else if (matchesKey(data, BROWSE_KEY)) {
            next = { view: "browse", key: turns[at]!.key, call: Math.max(0, glance.index()), errors: glance.errors() }
            return close()
          }
          else if (matchesKey(data, READER_TAB_KEY)) {
            next = { view: "text", key: turns[at]!.key }
            return close()
          }
          else if (kb.matches(data, "tui.select.cancel") || data === "q") {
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
  if (next?.view === "text") await openTurnReader(ctx, deps.speaker, undefined, next.key)
  else if (next?.view === "browse") await openTrailBrowser(ctx, next.key, next.call, next.errors)
}

/**
 * Open the full-screen trail browser on call `callIndex` of the turn with
 * `turnKey`; `errors` opens it listing only the failed calls.
 */
export async function openTrailBrowser(ctx: ExtensionContext, turnKey?: string, callIndex?: number, errors = false): Promise<void> {
  if (!ctx.hasUI) return
  const { all, turns } = loadTurns(ctx)
  if (turns.length === 0) {
    ctx.ui.notify("No tool calls in the session yet", "info")
    return
  }
  let at = nearestTurn(turns, all, turnKey)
  let back: { key: string; call: number; errors: boolean } | undefined
  const position = () => ({ index: at, total: turns.length, latest: turns[at]!.latest })
  const start = turns[at]!.key === turnKey ? (callIndex ?? 0) : 0
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const browser = new TrailBrowser(theme, () => tui.terminal.rows, position(), turns[at]!.calls, start, errors)
      const go = (direction: 1 | -1) => {
        const target = at + direction
        if (target < 0) return browser.showFlash("already at the first turn")
        if (target >= turns.length) return browser.showFlash("already at the latest turn")
        at = target
        browser.showTurn(turns[at]!.calls, position())
      }
      const copyOut = (text: string | undefined, what: string) => {
        if (text === undefined) return browser.showFlash(`no ${what} to copy`)
        void copyWith(ctx, deps.copy, text, what).then((flash) => {
          browser.showFlash(flash)
          tui.requestRender()
        })
      }
      return {
        render: (width: number) => browser.render(width),
        invalidate: () => browser.invalidate(),
        handleInput(data: string) {
          browser.clearFlash()
          const call = browser.current()
          if (matchesKey(data, PREV_TURN_KEY)) go(-1)
          else if (matchesKey(data, NEXT_TURN_KEY)) go(1)
          else if (kb.matches(data, "tui.select.up") || data === "k") browser.move(-1)
          else if (kb.matches(data, "tui.select.down") || data === "j") browser.move(1)
          else if (matchesKey(data, "shift+up")) browser.pageDetail(-1)
          else if (matchesKey(data, "shift+down")) browser.pageDetail(1)
          else if (data === "K" || kb.matches(data, "tui.select.pageUp")) browser.scrollDetail(-5)
          else if (data === "J" || kb.matches(data, "tui.select.pageDown") || data === " ") browser.scrollDetail(5)
          else if (matchesKey(data, "home") || data === "g") browser.top()
          else if (matchesKey(data, "end") || data === "G") browser.bottom()
          else if (data === ERRORS_KEY) browser.toggleErrors()
          else if (data === COPY_COMMAND_KEY) copyOut(call && commandText(call), "call")
          else if (data === COPY_OUTPUT_KEY) copyOut(call?.output, "output")
          else if (kb.matches(data, "tui.select.cancel") || data === "q") {
            const shown = call ? turns[at]!.calls.indexOf(call) : -1
            back = { key: turns[at]!.key, call: Math.max(0, shown), errors: browser.errors() }
            return done()
          }
          tui.requestRender()
        },
      }
    },
    { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%", margin: 0 } },
  )
  if (back) await openTrail(ctx, back.key, back.call, back.errors)
}

export function registerTrailReader(pi: ExtensionAPI, speaker?: TurnSpeaker, copy: ClipboardWriter = copyToClipboard): void {
  deps = { copy, speaker }
  setReaderTab((ctx, key) => openTrail(ctx, key))
  pi.registerCommand("cue:trail", {
    description: "Glance at the tool calls of the latest turn",
    handler: async (_args, ctx) => openTrail(ctx),
  })
}
