import { createBashToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { AGENT_ACTOR } from "../nats/store-events"
import { currentWorkdir } from "./lib/session-workdir"

/** Environment variable naming who ran a command; `agent` for the model's tool calls. */
export const ACTOR_ENV = "CUE_ACTOR"
/** Environment variable carrying the tool call id of the agent command. */
export const TOOL_CALL_ENV = "CUE_TOOL_CALL_ID"

/** Environment that marks a process as started by the agent's tool call. */
export function agentEnv(toolCallId: string): Record<string, string> {
  return { [ACTOR_ENV]: AGENT_ACTOR, [TOOL_CALL_ENV]: toolCallId }
}

/**
 * Replace the built-in bash tool with one that runs every command under
 * agentEnv, in the session workdir. A tag inherited by this pi process is
 * dropped, so only the agent's tool calls carry it.
 */
export function registerAgentBash(pi: ExtensionAPI, env: NodeJS.ProcessEnv = process.env): void {
  delete env[ACTOR_ENV]
  delete env[TOOL_CALL_ENV]
  const base = createBashToolDefinition(process.cwd())
  pi.registerTool({
    ...base,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const settings = pi.getSettings()
      const workdir = currentWorkdir(ctx)
      const tool = createBashToolDefinition(ctx.cwd, {
        commandPrefix: settings.shellCommandPrefix,
        shellPath: settings.shellPath,
        spawnHook: spawn => ({
          ...spawn,
          cwd: workdir,
          env: { ...spawn.env, PWD: workdir, ...agentEnv(toolCallId) },
        }),
      })
      return tool.execute(toolCallId, params, signal, onUpdate, ctx)
    },
  })
}
