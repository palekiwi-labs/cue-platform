import { buildSessionContext, convertToLlm, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { buildTree, calibrate, renderedPrompt, scaleTree, type Capture, type Extras, type WireMessage } from "../context-tree/model"
import { ContextTreeView, fmtTokens } from "../context-tree/view"

let last: Capture | undefined
let previous: Capture | undefined
let turnPrompt: string | undefined

function snapshot(messages: readonly unknown[]): WireMessage[] {
  return JSON.parse(JSON.stringify(messages)) as WireMessage[]
}

function fromSession(ctx: ExtensionCommandContext): Capture {
  const session = buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId())
  const messages = snapshot(convertToLlm(session.messages))
  if (messages[0]?.role !== "system") messages.unshift({ role: "system", content: ctx.getSystemPrompt() })
  return { at: Date.now(), messages }
}

function extrasOf(ctx: ExtensionCommandContext, capture: Capture): Extras {
  const options = ctx.getSystemPromptOptions() as Extras
  const effective = turnPrompt ?? ctx.getSystemPrompt()
  const prompt = { rendered: renderedPrompt(capture.messages), effective }
  return { skills: options.skills, contextFiles: options.contextFiles, prompt }
}

/** Register `/context-tree` and the hook capturing every request sent to the model. */
export function registerContextTree(pi: ExtensionAPI): void {
  pi.on("session_start", () => {
    last = undefined
    previous = undefined
    turnPrompt = undefined
  })
  pi.on("before_agent_start", (event) => {
    turnPrompt = event.systemPrompt
  })
  pi.on("context_with_system", (event) => {
    previous = last
    last = { at: Date.now(), messages: snapshot(event.messages) }
  })
  pi.registerCommand("context-tree", {
    description: "Show the context of the last model request as a tree",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return
      const capture: Capture = last ?? fromSession(ctx)
      const raw = buildTree(capture, last ? previous : undefined, extrasOf(ctx, capture))
      const cal = calibrate(capture.messages, ctx.model?.id) ?? calibrate(capture.messages)
      const roots = cal ? scaleTree(raw, cal.ratio) : raw
      const total = roots.reduce((n, r) => n + (r.counted === false ? 0 : r.tokens), 0)
      const basis = cal ? `scaled x${cal.ratio.toFixed(2)} from ${cal.replies} replies` : "o200k, uncalibrated"
      const when = last ? `last request ${new Date(capture.at).toLocaleTimeString()}` : "rebuilt from session (no request captured since load)"
      const reported = ctx.getContextUsage()?.tokens
      const piNote = reported ? `  pi reports ${fmtTokens(reported)}` : ""
      const header = `context tree  ${when}  ~${fmtTokens(total)} tok (${basis})${piNote}`
      await ctx.ui.custom<void>(
        (tui, theme, kb, done) => {
          const view = new ContextTreeView(theme, () => tui.terminal.rows, roots, header)
          return {
            render: (width: number) => view.render(width),
            invalidate: () => view.invalidate(),
            handleInput(data: string) {
              if (kb.matches(data, "tui.select.up") || data === "k") view.move(-1)
              else if (kb.matches(data, "tui.select.down") || data === "j") view.move(1)
              else if (matchesKey(data, "pageDown") || (view.isReading() && data === " ")) view.page(1)
              else if (matchesKey(data, "pageUp") || (view.isReading() && data === "b")) view.page(-1)
              else if (matchesKey(data, "right") || data === "l") view.expand()
              else if (matchesKey(data, "left") || data === "h") view.collapse()
              else if (data === " ") view.toggle()
              else if (kb.matches(data, "tui.select.confirm")) view.read()
              else if (kb.matches(data, "tui.select.cancel") || data === "q") {
                if (!view.back()) return done()
              }
              tui.requestRender()
            },
          }
        },
        {
          overlay: true,
          overlayOptions: () => ({ anchor: "center", width: "100%", maxHeight: "100%" }),
        },
      )
    },
  })
}
