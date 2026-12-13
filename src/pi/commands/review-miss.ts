import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { addressOf, missTrace, saveTranscript, writeMissTrace } from "../review-miss/report"
import { currentWorkdir } from "../lib/session-workdir"

/**
 * Register `/review:miss [comment]`: file a review miss report with a
 * copy of the session transcript. A comment is required.
 */
export function registerReviewMissCommand(pi: ExtensionAPI): void {
  pi.registerCommand("review:miss", {
    description: "Report something the review pipeline missed, with the session transcript",
    handler: async (args, ctx) => {
      let comment = args.trim()
      while (!comment) {
        const answer = await ctx.ui.input("What did the review miss? (required, esc cancels)")
        if (answer === undefined) return
        comment = answer.trim()
      }
      const sessionFile = ctx.sessionManager.getSessionFile()
      try {
        const transcript = sessionFile ? await saveTranscript(sessionFile) : undefined
        const trace = missTrace({
          comment,
          cwd: currentWorkdir(ctx),
          date: new Date(),
          sessionFile,
          sessionId: ctx.sessionManager.getSessionId(),
          transcript,
        })
        const path = await writeMissTrace(currentWorkdir(ctx), trace)
        ctx.ui.notify(`Review miss recorded: ${addressOf(path.split("\n").pop()!.trim())}`, "info")
      } catch (err) {
        ctx.ui.notify(`review:miss failed: ${(err as Error).message}`, "error")
      }
    },
  })
}
