import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerAcuityListener } from "./acuity"
import { registerAgentBash } from "./agent-actor"
import { registerActivityRecording } from "./lib/activity"
import { registerCompactionTrigger } from "./compaction/trigger"
import { registerContextCurrentCommand } from "./commands/context-current"
import { registerCueBrowser } from "./commands/cue-browser"
import { registerContextInjectCommand } from "./commands/context-inject"
import { registerContextPinsCommand } from "./commands/context-pins"
import { registerIdeaCommand } from "./commands/idea"
import { registerMemoryMonitor } from "./commands/memory-monitor"
import { registerPrBrowser } from "./commands/prs"
import { registerReviewMissCommand } from "./commands/review-miss"
import { registerReviewRunCommand } from "./commands/review-run"
import { registerViewsLauncher } from "./commands/views-launcher"
import { registerTaskReader } from "./commands/task-reader"
import { registerTrailReader } from "./commands/trail-reader"
import { registerMessageReader } from "./commands/message-reader"
import { registerSessionMenus } from "./commands/session-menus"
import { registerTurnSummary } from "./commands/turn-summary"
import { registerTurnReader } from "./commands/turn-reader"
import { registerThresholdsCommand } from "./commands/thresholds"
import { registerMcpCastAdapter } from "./mcp"
import { registerSessionNaming } from "./session-name"
import { registerInjectFlag } from "./inject-flag"
import { registerConfig } from "./lib/config"
import { thresholdsOf } from "./lib/session-thresholds"
import { registerTmuxLevel } from "./tmux-level"
import { registerFooter } from "./footer"
import { registerWelcomeHeader } from "./header"
import { registerSessionLabel } from "./session-label"
import { registerSessionEnv } from "./session-env"
import { registerStoreCommit } from "./store-commit"
import { registerCueSkillInjection } from "./skill-injection"
import { registerInjectionRenderer } from "./injection-render"
import { registerResponseStyle } from "./response-style"
import { registerSpeech } from "./speech"
import { cueAddTool } from "./tools/cue-add"
import { cueContextTool } from "./tools/cue-context"
import { cueContextExploreTool } from "./tools/cue-context-explore"
import { cueContextUsageTool } from "./tools/cue-context-usage"
import { cueLogTool } from "./tools/cue-log"
import { cuePlanTool } from "./tools/cue-plan"
import { cueRecallTool } from "./tools/cue-recall"
import { cueReviewTool } from "./tools/cue-review"
import { cueSessionLinkTool } from "./tools/cue-session-link"
import { cueSessionTaskTool } from "./tools/cue-session-task"
import { cueHandoverTool } from "./tools/cue-handover"
import { registerSessionTask } from "./commands/session-task"
import { cueTaskTool } from "./tools/cue-task"
import { saveBranchDiffTool } from "./tools/save-branch-diff"
import { delegateTool, supervisorStatusTool } from "./tools/delegate"

/**
 * Cue integration for the pi harness.
 *
 * Registers the cue tools (thin bridges over the CLI), orientation commands, and
 * exposes the cast MCP server's tools as generated `mcp-cast_*` tools.
 * Injects the full cue skill into every session's system prompt.
 * Installed via the repo-root `package.json` `pi` manifest.
 */
export default function cuePlatform(pi: ExtensionAPI): void {
  // Registered individually: each factory yields a distinctly-typed
  // ToolDefinition, so a homogeneous loop would widen to an incompatible union.
  registerConfig(pi)
  registerAgentBash(pi)
  pi.registerTool(cueAddTool(pi))
  pi.registerTool(cueContextTool(pi))
  pi.registerTool(cueContextExploreTool(pi))
  pi.registerTool(cueContextUsageTool(thresholdsOf))
  pi.registerTool(cueLogTool(pi, thresholdsOf))
  pi.registerTool(cuePlanTool(pi))
  pi.registerTool(cueRecallTool(pi))
  pi.registerTool(cueReviewTool(pi))
  pi.registerTool(cueSessionLinkTool(pi))
  pi.registerTool(cueSessionTaskTool(pi))
  pi.registerTool(cueHandoverTool(pi))
  pi.registerTool(cueTaskTool(pi))
  pi.registerTool(saveBranchDiffTool(pi))
  pi.registerTool(delegateTool())
  const statusTool = supervisorStatusTool()
  if (statusTool) pi.registerTool(statusTool)

  registerContextCurrentCommand(pi)
  registerContextInjectCommand(pi)
  registerContextPinsCommand(pi)
  registerCueBrowser(pi)
  registerMemoryMonitor(pi)
  registerPrBrowser(pi)
  registerViewsLauncher(pi)
  const speech = registerSpeech(pi)
  registerSessionMenus(pi, speech?.setting, speech?.voiceSetting)
  registerTurnSummary(pi, speech)
  registerTurnReader(pi, speech)
  registerTrailReader(pi, speech)
  registerMessageReader(pi, speech)
  registerTaskReader(pi)
  registerIdeaCommand(pi)
  registerReviewRunCommand(pi)
  registerReviewMissCommand(pi)
  registerThresholdsCommand(pi)
  registerAcuityListener(pi)
  registerActivityRecording(pi)
  registerCompactionTrigger(pi)
  registerStoreCommit(pi)
  registerFooter(pi, thresholdsOf)
  registerTmuxLevel(pi, thresholdsOf)
  registerWelcomeHeader(pi)
  registerMcpCastAdapter(pi)
  registerCueSkillInjection(pi)
  registerInjectionRenderer(pi)
  registerResponseStyle(pi)
  registerSessionNaming(pi)
  registerInjectFlag(pi)
  registerSessionLabel(pi)
  registerSessionEnv(pi)
  registerSessionTask(pi)
}
