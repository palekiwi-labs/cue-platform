import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent"
import { stripFrontmatter } from "@earendil-works/pi-coding-agent"
import { readFile } from "node:fs/promises"
import { runCue } from "./lib/cue-exec"
import { currentTask } from "./lib/session-task"
import { currentContext } from "./lib/current-context"
import { currentProject, markProjectContext } from "./lib/session-project"
import { taskKind } from "./lib/task-kind"
import { currentWorkdir } from "./lib/session-workdir"

/** Skill injected when the session's context is a project. */
export const COORDINATOR_SKILL_NAME = "cue-coordinator"

/** Names of the skills to inject, given whether the session's context is a project. */
export function injectedSkillNames(project: boolean): readonly string[] {
  return project ? [COORDINATOR_SKILL_NAME] : []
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

/** Prompt section name carrying an injected skill. */
export function skillSectionName(name: string): string {
  return `${name}-skill`
}

/** Text of an injected skill's prompt section; pi wraps it in its tag. */
export function skillSectionText(skill: LoadedSkill): string {
  return [
    `The \`${skill.name}\` skill below (${skill.path}) is already loaded in`,
    `full. Do not read its SKILL.md again; follow it as written.`,
    "",
    skill.body.trim(),
  ].join("\n")
}

/** Prompt section carrying the live session state. */
export const SESSION_STATE_SECTION = "cue-session-state"

/**
 * Prompt sections carrying the injected skills and the live session state,
 * keyed by section name in prompt order. Skill bodies are injected verbatim
 * (frontmatter stripped): agents reading SKILL.md through a generic read
 * tool truncate it.
 */
export function cueSections(skills: readonly LoadedSkill[], state: string): Record<string, string> {
  const sections: Record<string, string> = {}
  for (const skill of skills) sections[skillSectionName(skill.name)] = skillSectionText(skill)
  sections[SESSION_STATE_SECTION] = state
  return sections
}

/** Rendered text of the cue sections, as pi wraps them, for token estimates. */
export function renderSections(sections: Record<string, string>): string {
  return Object.entries(sections)
    .map(([name, text]) => `<${name}>\n${text}\n</${name}>`)
    .join("\n\n")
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
 * Set the session state, and the coordinator skill in project sessions, as
 * prompt sections on every agent turn; pi patches only changed sections. The cue and cue-platform texts
 * reach the prompt through the global AGENTS.md built by the home-manager
 * module, not through this extension.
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

    const status = task ? null : await cueStatus(pi, currentWorkdir(ctx))
    const options = event.systemPromptOptions
    if (!options) return
    for (const name of Object.keys(options.sections)) {
      if (name.endsWith("-skill") || name === SESSION_STATE_SECTION) delete options.sections[name]
    }
    Object.assign(options.sections, cueSections(loaded, sessionState(status, task, task ? taskKind(task) : undefined, project)))
  })
}
