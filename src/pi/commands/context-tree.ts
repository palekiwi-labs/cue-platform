import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent"
import { matchesKey } from "@earendil-works/pi-tui"
import { buildTree, type Capture, type Extras, type WireMessage } from "../context-tree/model"
import { ContextTreeView } from "../context-tree/view"

let last: Capture | undefined
let previous: Capture | undefined

function snapshot(messages: readonly unknown[]): WireMessage[] {
  return JSON.parse(JSON.stringify(messages)) as WireMessage[]
}

function extrasOf(ctx: ExtensionCommandContext): Extras {
  const options = ctx.getSystemPromptOptions() as Extras
  return { skills: options.skills, contextFiles: options.contextFiles }
}

/** Register `/context-tree` and the hook capturing every request sent to the model. */
export function registerContextTree(pi: ExtensionAPI): void {
  pi.on("session_start", () => {
    last = undefined
    previous = undefined
  })
  pi.on("context_with_system", (event) => {
    previous = last
    last = { at: Date.now(), messages: snapshot(event.messages) }
  })
  pi.registerCommand("context-tree", {
    description: "Show the context of the last model request as a tree",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return
      const capture: Capture = last ?? { at: Date.now(), messages: [{ role: "system", content: ctx.getSystemPrompt() }] }
      const roots = buildTree(capture, last ? previous : undefined, extrasOf(ctx))
      const total = roots.reduce((n, r) => n + r.tokens, 0)
      const when = last ? `last request ${new Date(capture.at).toLocaleTimeString()}` : "no request yet: live system prompt only"
      const header = `context tree  ${when}  ~${total} tok`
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
