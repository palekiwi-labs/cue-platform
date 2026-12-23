import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent"
import { stripFrontmatter } from "@earendil-works/pi-coding-agent"
import { readFile } from "node:fs/promises"
import { runCue } from "./lib/cue-exec"
import { currentTask } from "./lib/session-task"
import { currentContext } from "./lib/current-context"
import { currentProject, markProjectContext } from "./lib/session-project"
import { taskKind } from "./lib/task-kind"
import { currentWorkdir } from "./lib/session-workdir"

/** Name of the foundational skill injected into every session. */
export const CUE_SKILL_NAME = "cue"

/** Name of the procedures skill injected after the cue skill. */
export const PLATFORM_SKILL_NAME = "cue-platform"

/** Skills injected into every session, in order. */
export const INJECTED_SKILLS = [CUE_SKILL_NAME, PLATFORM_SKILL_NAME] as const

/** Skill injected after the others when the session's context is a project. */
export const COORDINATOR_SKILL_NAME = "cue-coordinator"

/** Names of the skills to inject, given whether the session's context is a project. */
export function injectedSkillNames(project: boolean): readonly string[] {
  return project ? [...INJECTED_SKILLS, COORDINATOR_SKILL_NAME] : INJECTED_SKILLS
}

let injectedPaths: string[] = []

/** SKILL.md paths of the skills injected on the latest turn, in order. */
export function injectedSkillPaths(): readonly string[] {
  return injectedPaths
}

export interface LoadedSkill {
  name: string
  body: string
  path: string
}

/**
 * Session state for the system prompt. With an active task only its
 * address and kind are given: the task's context is implied. Otherwise
 * the raw `cue status` output (null when unavailable) and
 * `active task: none`.
 */
export function sessionState(
  status: string | null,
  task: string | undefined,
  kind?: string,
  project?: string,
): string {
  const projectLine = project ? `\nproject: ${project}` : ""
  if (task) return (kind ? `active task: ${task}\ntask kind: ${kind}` : `active task: ${task}`) + projectLine
  const context =
    status === null || status === ""
      ? "cue status unavailable: no active context is resolved. Do not " +
        "attempt context-less writes; create a context or ask the operator."
      : status
  return `${context}\nactive task: none${projectLine}`
}

function skillSection(skill: LoadedSkill): string {
  return [
    `<${skill.name}-skill path="${skill.path}">`,
    `The \`${skill.name}\` skill below is already loaded in full. Do not read its`,
    `SKILL.md again; follow it as written.`,
    "",
    skill.body.trim(),
    `</${skill.name}-skill>`,
  ].join("\n")
}

/**
 * Build the system prompt block carrying the injected skills and the live
 * session state.
 *
 * Skill bodies are injected verbatim (frontmatter stripped): the protocol
 * is essential and agents reading SKILL.md through a generic read tool
 * truncate it.
 */
export function buildSkillBlock(skills: readonly LoadedSkill[], state: string): string {
  return [
    ...skills.map(skillSection).flatMap((s) => [s, ""]),
    "<cue-session-state>",
    state,
    "</cue-session-state>",
  ].join("\n")
}

/** Locate a skill by name among the skills pi has loaded. */
export function findSkill(skills: Skill[] | undefined, name: string): Skill | undefined {
  return skills?.find((s) => s.name === name)
}

async function readSkill(skill: Skill): Promise<LoadedSkill | string> {
  try {
    return { name: skill.name, body: stripFrontmatter(await readFile(skill.filePath, "utf8")), path: skill.filePath }
  } catch {
    return `${skill.name} skill could not be read: ${skill.filePath}`
  }
}

async function cueStatus(pi: ExtensionAPI, cwd: string): Promise<string | null> {
  try {
    return await runCue(pi, ["status"], cwd)
  } catch {
    return null
  }
}

/**
 * Inject the cue and cue-platform skills into the system prompt on every
 * agent turn.
 *
 * `before_agent_start` runs in every pi mode (interactive, print, rpc), so
 * subagents spawned as pi processes receive them too. Rewriting the system
 * prompt per turn keeps the skills out of the message history, so they
 * cannot be compacted away. Skills are re-read each turn: edits to SKILL.md
 * take effect without a copy step or restart. Without the cue skill nothing
 * is injected; a missing cue-platform skill only drops that section.
 */
export function registerCueSkillInjection(pi: ExtensionAPI): void {
  const warned = new Set<string>()
  const warn = (ctx: { hasUI: boolean; ui: { notify(m: string, level: "warning"): void } }, message: string) => {
    if (warned.has(message)) return
    warned.add(message)
    if (ctx.hasUI) ctx.ui.notify(message, "warning")
  }

  pi.on("before_agent_start", async (event, ctx) => {
    const branch = ctx.sessionManager.getBranch()
    const task = currentTask(branch)
    const context = currentContext(branch)
    if (context && !currentProject(branch)) markProjectContext(pi, branch, context)
    const project = currentProject(ctx.sessionManager.getBranch())
    const loaded: LoadedSkill[] = []
    for (const name of injectedSkillNames(project !== undefined)) {
      const skill = findSkill(event.systemPromptOptions?.skills, name)
      const read = skill ? await readSkill(skill) : `${name} skill not loaded by pi; not injected`
      if (typeof read === "string") warn(ctx, read)
      else loaded.push(read)
    }
    injectedPaths = loaded.map((s) => s.path)
    if (loaded[0]?.name !== CUE_SKILL_NAME) return undefined

    const status = task ? null : await cueStatus(pi, currentWorkdir(ctx))
    const block = buildSkillBlock(loaded, sessionState(status, task, task ? taskKind(task) : undefined, project))
    return { systemPrompt: `${event.systemPrompt}\n\n${block}` }
  })
}
