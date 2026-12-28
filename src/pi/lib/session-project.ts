import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { isProjectContext } from "./context-kind"
import type { BranchEntry } from "./current-context"

/**
 * The session's project: the newest `custom` entry of this type on the
 * active branch. Recorded whenever the session associates a context with
 * `metadata.kind: project`, and kept while the session moves to other contexts, so
 * a coordinator session stays one after linking a member context or
 * setting a task in it.
 */
export const SESSION_PROJECT_TYPE = "cue-session-project"

export interface SessionProjectData {
  project: string
}

/** Canonical address of the session's project, or undefined when it has none. */
export function currentProject(branch: readonly BranchEntry[]): string | undefined {
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i]!
    if (e.type !== "custom" || e.customType !== SESSION_PROJECT_TYPE) continue
    const project = (e.data as Partial<SessionProjectData> | undefined)?.project
    if (typeof project === "string" && project !== "") return project
  }
  return undefined
}

/** Record `project` as the session's project unless it already is. */
export function setSessionProject(
  pi: Pick<ExtensionAPI, "appendEntry">,
  branch: readonly BranchEntry[],
  project: string,
): void {
  if (currentProject(branch) === project) return
  pi.appendEntry(SESSION_PROJECT_TYPE, { project } satisfies SessionProjectData)
}

/** Record `context` as the session's project when it has `metadata.kind: project`. */
export function markProjectContext(
  pi: Pick<ExtensionAPI, "appendEntry">,
  branch: readonly BranchEntry[],
  context: string,
  root?: string,
): void {
  if (isProjectContext(context, root)) setSessionProject(pi, branch, context)
}
