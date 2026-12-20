import type { ToolDefinition } from "@earendil-works/pi-coding-agent"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { Type } from "typebox"
import {
  type Roster,
  BACKGROUND_GUARDRAIL,
  MAX_TASKS,
  buildDescription,
  parseSupervisorRoster,
  selectableAliases,
} from "../lib/delegate-helpers"
import { SUPERVISOR_BINARY } from "../lib/supervisor-cli"
import { delegateStatusTool, executeSupervisorDelegate } from "./delegate-supervisor"
import { currentWorkdir } from "../lib/session-workdir"

function makeParameters(names: string[], aliases: string[]) {
  return Type.Object({
    prompt: Type.Optional(
      Type.String({
        description:
          "Shared instructions for every task that sets no prompt of its " +
          "own; the usual place for the brief when tasks differ only in " +
          "agent or model. Write it out in full — goal, relevant paths " +
          "and facts, and what to return; never a placeholder, variable, " +
          "or reference. The delegated agents cannot see this " +
          "conversation.",
      }),
    ),
    tasks: Type.Array(
      Type.Object({
        agent: Type.Unsafe<string>({
          type: "string",
          enum: names,
          description: "Name of an agent from the list in the tool description.",
        }),
        prompt: Type.Optional(
          Type.String({
            description:
              "Instructions for this task only, replacing the top-level " +
              "prompt. Use it only when tasks need different briefs. Same " +
              "rules: complete and self-contained, written out in full; " +
              "never a placeholder, variable, or reference.",
          }),
        ),
        model: Type.Optional(
          Type.Unsafe<string>({
            type: "string",
            enum: aliases,
            description:
              "Model alias for this task; must be in the agent's allowlist " +
              "shown in the tool description. Omit to use the agent's " +
              "default (marked *).",
          }),
        ),
        dir: Type.Optional(
          Type.String({
            description:
              "Directory the agent runs in (child pi loads that repo's " +
              "AGENTS.md and project files). Absolute, or relative to the " +
              "session directory (git -C convention). Omit for the session " +
              "cwd; ignored when worktree is set.",
          }),
        ),
        worktree: Type.Optional(
          Type.Union(
            [
              Type.Boolean({
                description:
                  "Shorthand for { base: 'HEAD' }: throwaway worktree at " +
                  "the session repo's current HEAD.",
              }),
              Type.Object({
                base: Type.String({
                  description:
                    "Git revision (commit hash, branch, or tag) the " +
                    "worktree is created at. Pass the reviewed commit " +
                    "hash so every agent in a workflow sees the same " +
                    "pinned tree even if the operator keeps committing.",
                }),
              }),
            ],
            {
              description:
                "Run in a throwaway git worktree of the session repo, " +
                "deleted when the task finishes. Use when the agent must " +
                "see the source while you keep editing the branch (e.g. " +
                "code reviews).",
            },
          ),
        ),
      }),
      {
        minItems: 1,
        maxItems: MAX_TASKS,
        description: `1 to ${MAX_TASKS} tasks, run in parallel.`,
      },
    ),
    context: Type.Optional(
      Type.String({
        description:
          "Optional canonical cue context address '<org>/<repo>/<context>' " +
          "the agents work in (their CUE_CONTEXT). Defaults to this " +
          "session's active context.",
      }),
    ),
    background: Type.Optional(
      Type.Boolean({
        description:
          BACKGROUND_GUARDRAIL +
          "Return at once with the batch id instead of waiting; the " +
          "runs keep going without you. Collect or cancel them later " +
          "with delegate-status.",
      }),
    ),
  })
}

/** Read the supervisor roster once, at extension load. */
function loadRoster(cwd: string): { roster: Roster; error?: string } {
  try {
    const stdout = execFileSync(SUPERVISOR_BINARY, ["agents"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    return { roster: parseSupervisorRoster(stdout) }
  } catch (err) {
    return { roster: { agents: [], models: {} }, error: (err as Error).message }
  }
}

export function delegateTool(cwd: string = process.cwd()) {
  const { roster, error } = loadRoster(cwd)
  const names = roster.agents.map((a) => a.name)
  const parameters = makeParameters(names, selectableAliases(roster))
  let description = buildDescription(roster)
  if (error) description += `\n\n(${SUPERVISOR_BINARY} roster unavailable at load: ${error})`

  const tool: ToolDefinition<typeof parameters> = {
    name: "delegate",
    label: "delegate",
    description,
    promptSnippet:
      "Delegate self-contained prompts to named agents, run in parallel; " +
      "keeps your own context small.",
    parameters,
    async execute(toolCallId, args, signal, _onUpdate, ctx) {
      const workdir = currentWorkdir(ctx)
      return executeSupervisorDelegate(
        toolCallId,
        {
          prompt: args.prompt,
          tasks: args.tasks.map((t) => ({
            agent: t.agent,
            prompt: t.prompt,
            cwd: t.dir && !t.worktree ? resolve(workdir, t.dir) : workdir,
            ...(t.model ? { model: t.model } : {}),
            ...(t.worktree ? { worktree: t.worktree === true ? { base: "HEAD" } : t.worktree } : {}),
          })),
          ...(args.context ? { context: args.context } : {}),
          background: args.background === true,
        },
        roster,
        signal,
        ctx,
      )
    },
  }
  return tool
}
