import { buildReport } from "../lib/context-usage"
import { storedThresholds } from "../lib/session-thresholds"
import { withViewSwitch } from "../lib/view-switch"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { readFile, stat, unlink } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionContext,
  getAgentDir,
  SessionManager,
} from "@earendil-works/pi-coding-agent"
import type { TUI } from "@earendil-works/pi-tui"
import { type BrowserDeps, type BrowserScope, type BrowserStart, CueBrowser, type Target } from "../browser/browser"
import { parseLog, sortLog } from "../browser/log"
import { type ContextRow, parseContextTree } from "../browser/model"
import { loadArtifacts } from "../task-graph/load"
import { updatePriority, updateStatus } from "../lib/mutations"
import { loadTaskCounts } from "../lib/task-counts"
import { fallbackDescription, parseSession, type SessionRow, scopeOfRemote } from "../browser/sessions"
import { loadSessionRows, sessionFiles, type SessionRowsProgress } from "../lib/session-files"
import { currentContext, slugOf } from "../lib/current-context"
import { currentProject } from "../lib/session-project"
import { isProjectContext } from "../lib/context-kind"
import { storeRoot } from "../lib/store-root"
import { currentWorkdir } from "../lib/session-workdir"

export { storeRoot }
import { cueBestEffort } from "./common"
import { injectArgs } from "./context-inject"
import { linkContext } from "./context-pins"
import { currentTask, normalizeTaskAddress, setSessionTask, taskContextOf } from "../lib/session-task"
import { registerMainViewKey } from "../lib/main-view-keys"

const editorCommand = (): string =>
  process.env.VISUAL || process.env.EDITOR || "nvim"

/** Hand the terminal to $EDITOR, as pi's own external-editor action does. */
export async function editInTerminal(tui: TUI, path: string): Promise<void> {
  tui.stop()
  try {
    await new Promise<void>((resolve) => {
      const [cmd, ...args] = editorCommand().split(/\s+/)
      const child = spawn(cmd!, [...args, path], { stdio: "inherit" })
      child.on("close", () => resolve())
      child.on("error", () => resolve())
    })
  } finally {
    tui.start()
    tui.requestRender(true)
  }
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`

/**
 * tmux argv for a new window running a shell command under the
 * direnv environment of cwd, as an interactive shell there would get.
 */
export function tmuxWindowArgs(name: string, cwd: string, command: string, session?: string): string[] {
  const target = session ? ["-t", `=${session}:`] : []
  const window = ["new-window", ...target, "-n", name, "-c", cwd, `direnv exec ${shellQuote(cwd)} ${command}`]
  return session ? [...window, ";", "switch-client", "-t", `=${session}`] : window
}

const scopeOf = (address: string): string => address.split("/").slice(0, 2).join("/")

/** Path of the tmux session named exactly `name`, if it exists. */
export function tmuxSessionPath(name: string): string | undefined {
  const r = spawnSync("tmux", ["display-message", "-p", "-t", `=${name}:`, "#{session_path}"], {
    encoding: "utf8",
  })
  const path = r.status === 0 ? r.stdout.trim() : ""
  return path || undefined
}

/** Name of the tmux session this pi runs in, if any. */
export function currentTmuxSession(): string | undefined {
  if (!process.env.TMUX) return undefined
  const pane = process.env.TMUX_PANE
  const r = spawnSync("tmux", ["display-message", "-p", ...(pane ? ["-t", pane] : []), "#{session_name}"], {
    encoding: "utf8",
  })
  const name = r.status === 0 ? r.stdout.trim() : ""
  return name || undefined
}

/**
 * The browser's project: the tmux session's name when it is a project
 * context, else the project the pi session recorded.
 */
export function browserProject(
  tmuxSession: string | undefined,
  recorded: string | undefined,
  isProject: (address: string) => boolean = isProjectContext,
): string | undefined {
  return tmuxSession && isProject(tmuxSession) ? tmuxSession : recorded
}

/** Run a shell command in a new tmux window; error text on failure. */
export function tmuxWindow(name: string, cwd: string, command: string, session?: string): string | undefined {
  if (!process.env.TMUX) return "not inside tmux"
  spawn("tmux", tmuxWindowArgs(name, cwd, command, session), {
    detached: true,
    stdio: "ignore",
  }).unref()
  return undefined
}

/** Open a file in a new tmux window next to pi; error text on failure. */
export function openInTmux(path: string): string | undefined {
  const name = path.split("/").pop() ?? "cue"
  return tmuxWindow(name, dirname(path), `${editorCommand()} ${shellQuote(path)}`)
}

/**
 * Start a fresh pi session for a context. Here: shortcut contexts
 * cannot call newSession, so dispatch the hidden /resume-open command,
 * whose command context can.
 * In tmux: a new window running pi with the inject command as its
 * first message. An optional note follows the orientation.
 */
export function newSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  address: string,
  target: Target,
  note?: string,
  task?: string,
): string | undefined {
  const args = injectArgs(address, { note, task })
  if (target === "tmux") {
    const inject = `/cue:context:inject ${args}`
    const scope = scopeOf(address)
    const path = process.env.TMUX ? tmuxSessionPath(scope) : undefined
    return tmuxWindow(slugOf(address) || "pi", path ?? currentWorkdir(ctx), `pi ${shellQuote(inject)}`, path && scope)
  }
  if (!ctx.isIdle()) return "wait for the agent to finish to start a session here"
  pi.sendUserMessage(`/resume-open new ${args}`, { expandPromptTemplates: true })
  return undefined
}

/** Resume a session here (via /resume-open) or in a new tmux window. */
export function resumeSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  session: SessionRow,
  target: Target,
): string | undefined {
  if (target === "tmux") {
    const name = session.address ? slugOf(session.address) : "pi"
    const scope = session.address ? scopeOf(session.address) : ""
    const path = scope && process.env.TMUX ? tmuxSessionPath(scope) : undefined
    return tmuxWindow(
      name || "pi",
      session.cwd || path || currentWorkdir(ctx),
      `pi --session ${shellQuote(session.path)}`,
      path && scope,
    )
  }
  if (!ctx.isIdle()) return "wait for the agent to finish to resume here"
  pi.sendUserMessage(`/resume-open ${session.path}`, { expandPromptTemplates: true })
  return undefined
}

/** The virtual store root from `CUE_ROOT`, when set. */
export function cueRoot(): string | undefined {
  return process.env.CUE_ROOT?.trim() || undefined
}

/** `cue context tree` arguments for a browser scope. */
export function contextTreeArgs(
  archived: boolean,
  scope: BrowserScope,
  project?: string,
  root = cueRoot(),
): string[] {
  const top = scope === "root" ? root : scope === "project" ? project : undefined
  const narrow = top ? ["--root", top, "--scope", "store"] : ["--no-root", "--scope", "store"]
  return ["context", "tree", "--sort", "recency", "--json", ...(archived ? ["--archived"] : []), ...narrow]
}

async function loadContextTree(
  pi: ExtensionAPI,
  cwd: string,
  archived: boolean,
  scope: BrowserScope,
  project?: string,
) {
  return parseContextTree(await cueBestEffort(pi, cwd, contextTreeArgs(archived, scope, project)))
}

function rootMembers(rows: ContextRow[]): Set<string> {
  return new Set(rows.map((r) => r.address))
}

/** Scope of a working directory from its git origin; cached per cwd. */
const cwdScopes = new Map<string, string | undefined>()
function cwdScope(cwd: string): string | undefined {
  if (!cwdScopes.has(cwd)) {
    let scope: string | undefined
    if (existsSync(cwd)) {
      const r = spawnSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" })
      if (r.status === 0) scope = scopeOfRemote(r.stdout)
    }
    cwdScopes.set(cwd, scope)
  }
  return cwdScopes.get(cwd)
}

/** Browser state across runs: per project or repository scope, e.g. the recency window. */
const STATE_FILE = join(
  process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
  "cue-platform",
  "browser.json",
)

type BrowserState = Record<string, { recencyDays?: number }>

function readState(): BrowserState {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8")) as unknown
    return parsed && typeof parsed === "object" ? (parsed as BrowserState) : {}
  } catch {
    return {}
  }
}

export function storedRecencyDays(cwd: string, project?: string): number | undefined {
  const scope = project ?? cwdScope(cwd)
  const days = scope ? readState()[scope]?.recencyDays : undefined
  return typeof days === "number" ? days : undefined
}

export function saveRecencyDays(cwd: string, days: number, project?: string): void {
  const scope = project ?? cwdScope(cwd)
  if (!scope) return
  const state = readState()
  state[scope] = { ...state[scope], recencyDays: days }
  try {
    mkdirSync(dirname(STATE_FILE), { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n")
  } catch {
    // Best effort: the window just resets next time.
  }
}

/**
 * Every pi session in the browser's scope, newest first. In the project
 * scope a session belongs when its context is in the project's subtree or
 * it recorded the project as its own. Each session file is parsed once, in pi's order and
 * concurrency; `onProgress` receives the in-scope rows loaded so far.
 */
export async function loadSessions(
  pi: ExtensionAPI,
  cwd: string,
  scope: BrowserScope = "store",
  project?: string,
  onProgress?: SessionRowsProgress,
): Promise<SessionRow[]> {
  const paths = await sessionFiles(join(getAgentDir(), "sessions"))
  const narrowed = scope === "root" || (scope === "project" && project !== undefined)
  const members = narrowed ? rootMembers(await loadContextTree(pi, cwd, false, scope, project)) : undefined
  const keep = (rows: SessionRow[]) =>
    members
      ? rows.filter((s) =>
        (s.address !== undefined && members.has(s.address)) || (scope === "project" && s.project === project))
      : rows
  return loadSessionRows(paths, sessionRow, keep, onProgress)
}

async function sessionRow(path: string): Promise<SessionRow | null> {
  const parsed = parseSession(await readFile(path, "utf8"))
  if (!parsed) return null
  const { cwd, meta } = parsed
  const modified = parsed.modified ?? (await stat(path)).mtimeMs
  return {
    path,
    cwd,
    cwdScope: cwd ? cwdScope(cwd) : undefined,
    address: meta.address,
    project: meta.project,
    description: meta.description ?? fallbackDescription(parsed.name, parsed.firstMessage),
    label: meta.label,
    task: meta.task,
    tokens: meta.tokens,
    level: meta.tokens === null ? undefined : buildReport(meta.tokens, storedThresholds(meta.thresholds)).level,
    modified: Math.floor(modified / 1000),
  }
}

/** Prefer the trash CLI, as pi's own picker does; fall back to unlink. */
async function deleteSessionFile(path: string): Promise<string> {
  try {
    const r = spawnSync("trash", [path], { encoding: "utf8" })
    if (r.status === 0 || !existsSync(path)) return "moved to trash"
  } catch {
    // no trash CLI
  }
  await unlink(path)
  return "deleted"
}

/** Append a clearing label entry for every labeled entry in the file. */
function clearSessionLabels(path: string): void {
  const sm = SessionManager.open(path)
  for (const e of sm.getEntries()) {
    if (sm.getLabel(e.id) !== undefined) sm.appendLabelChange(e.id, undefined)
  }
}

async function createArtifact(
  pi: ExtensionAPI,
  cwd: string,
  address: string,
  type: string,
  filename: string,
): Promise<{ path: string } | { error: string }> {
  const status = type === "task" || type === "plan" ? ["-f", "status=open"] : []
  const r = await pi.exec(
    "cue",
    ["add", "--type", type, "--context", address, ...status, filename, ""],
    { cwd },
  )
  const out = r.stdout.trim().split("\n").pop() ?? ""
  if (r.code !== 0 || !out.startsWith("/")) {
    return { error: (r.stderr || r.stdout).trim() || `cue add failed (${r.code})` }
  }
  return { path: out }
}

/**
 * The context pi linked to this session. A session is a pi concept, so
 * cue's ambient resolution ($CUE_CONTEXT, branch config) does not count.
 */
const sessionContext = (ctx: ExtensionContext): string | undefined =>
  currentContext(ctx.sessionManager.getBranch())

export async function openBrowser(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  start: BrowserStart,
): Promise<void> {
  if (!ctx.hasUI) return
  const sessionAddress = () => currentContext(ctx.sessionManager.getBranch())
  const tmuxSession = currentTmuxSession()
  const project = () => browserProject(tmuxSession, currentProject(ctx.sessionManager.getBranch()))
  await ctx.ui.custom<void>(
    (tui, theme, kb, done) => {
      const deps: BrowserDeps = {
        loadContexts: (archived, scope) => loadContextTree(pi, currentWorkdir(ctx), archived, scope, project()),
        root: cueRoot,
        project,
        loadTaskCounts: (addresses) => loadTaskCounts(currentWorkdir(ctx), addresses),
        recencyDays: () => storedRecencyDays(currentWorkdir(ctx), project()),
        saveRecencyDays: (days) => saveRecencyDays(currentWorkdir(ctx), days, project()),
        loadArtifacts: (address) => loadArtifacts(currentWorkdir(ctx), storeRoot(currentWorkdir(ctx)), address),
        setStatus: (address, status) => updateStatus(currentWorkdir(ctx), address, status),
        setPriority: (address, priority) => updatePriority(currentWorkdir(ctx), address, priority),
        activeTask: () => currentTask(ctx.sessionManager.getBranch()),
        sessionAddress,
        createContext: async (parent, slug) => {
          const r = await pi.exec("cue", ["context", "create", "--parent", parent, slug], {
            cwd: currentWorkdir(ctx),
          })
          return r.code === 0 ? undefined : r.stderr.trim() || "cue context create failed"
        },
        setPinned: async (address, pinned) => {
          const r = await pi.exec("cue", ["context", pinned ? "pin" : "unpin", address], {
            cwd: currentWorkdir(ctx),
          })
          return r.code === 0 ? undefined : r.stderr.trim() || `cue context ${pinned ? "pin" : "unpin"} failed`
        },
        setArchived: async (address, archived) => {
          const cmd = archived ? "archive" : "unarchive"
          const r = await pi.exec("cue", ["context", cmd, address], { cwd: currentWorkdir(ctx) })
          return r.code === 0 ? undefined : r.stderr.trim() || `cue context ${cmd} failed`
        },
        link: (address) => linkContext(pi, ctx, address),
        setTask: async (address) => {
          const normalized = normalizeTaskAddress(address)
          if (!normalized) return `not a task address: ${address}`
          if (!existsSync(join(storeRoot(currentWorkdir(ctx)), normalized))) return `no such task: ${normalized}`
          const context = taskContextOf(normalized)!
          if (sessionAddress() !== context) await linkContext(pi, ctx, context)
          setSessionTask(pi, ctx, normalized)
          return undefined
        },
        linkBlocker: (address) => {
          const task = currentTask(ctx.sessionManager.getBranch())
          return task && taskContextOf(task) !== address ? `active task ${slugOf(task)}` : undefined
        },
        editFile: (path) => editInTerminal(tui, path),
        openInTmux,
        copy: copyToClipboard,
        create: (address, type, filename) =>
          createArtifact(pi, currentWorkdir(ctx), address, type, filename),
        newSession: (address, target, task) =>
          newSession(pi, ctx, address, target, undefined, task),
        loadSessions: (scope, onProgress) => loadSessions(pi, currentWorkdir(ctx), scope, project(), onProgress),
        currentSession: () => ctx.sessionManager.getSessionFile(),
        currentCwd: () => {
          const cwd = ctx.sessionManager.getCwd()
          return { cwd, scope: cwdScope(cwd) }
        },
        resume: (session, target) => resumeSession(pi, ctx, session, target),
        deleteSession: deleteSessionFile,
        clearLabels: clearSessionLabels,
        describeSession: async (path, text) => {
          // The active session's live SessionManager would not see a
          // write to its file, so go through pi like /describe does.
          if (path === ctx.sessionManager.getSessionFile()) {
            pi.appendEntry("session-description", { text })
            if (process.env.TMUX && process.env.TMUX_PANE) {
              await pi.exec("tmux", ["set-option", "-wq", "-t", process.env.TMUX_PANE, "@pi_desc", text]).catch(() => {})
            }
          } else {
            SessionManager.open(path).appendCustomEntry("session-description", { text })
          }
        },
        loadLog: async (address) =>
          sortLog(parseLog(await cueBestEffort(pi, currentWorkdir(ctx), ["log", "list", "--context", address]))),
        storeRoot: () => storeRoot(currentWorkdir(ctx)),
      }
      const view = new CueBrowser(tui, theme, kb, deps, () => done(), start)
      return withViewSwitch(view, ctx, tui, theme, kb, () => done())
    },
    {
      overlay: true,
      overlayOptions: {
        anchor: "top-left",
        width: "100%",
        maxHeight: "100%",
        margin: 0,
      },
    },
  )
}

export async function openArtifacts(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  const address = sessionContext(ctx)
  if (!address) {
    ctx.ui.notify("cue: this session has no context; opening contexts", "info")
    return openBrowser(pi, ctx, { view: "contexts" })
  }
  return openBrowser(pi, ctx, {
    view: "artifacts",
    context: { address, slug: slugOf(address) },
  })
}

/** Start a session for the session's project, else an unlinked one. */
function newSessionFromMainView(pi: ExtensionAPI, ctx: ExtensionContext, target: Target): void {
  const project = browserProject(currentTmuxSession(), currentProject(ctx.sessionManager.getBranch()))
  if (!project) {
    const err = target === "tmux" ? tmuxWindow("pi", currentWorkdir(ctx), "pi") : pi.sendUserMessage("/resume-open new")
    if (err) ctx.ui.notify(err, "warning")
    return
  }
  const err = newSession(pi, ctx, project, target)
  if (err) return ctx.ui.notify(err, "warning")
  if (target === "tmux") ctx.ui.notify(`started a session for ${slugOf(project)} in tmux`, "info")
}

/** Register the browser commands and their shortcuts. */
export function registerCueBrowser(pi: ExtensionAPI): void {
  pi.registerCommand("cue:browse", {
    description: "Browse cue contexts (full screen)",
    handler: async (_args, ctx) => openBrowser(pi, ctx, { view: "contexts" }),
  })
  pi.registerCommand("cue:artifacts", {
    description: "Browse artifacts of the session context",
    handler: async (_args, ctx) => openArtifacts(pi, ctx),
  })
  registerMainViewKey({ key: "c", label: "contexts", group: "view", run: (ctx) => openBrowser(pi, ctx, { view: "contexts" }) })
  pi.registerCommand("cue:sessions", {
    description: "Browse and resume pi sessions, grouped by cue context",
    handler: async (_args, ctx) => openBrowser(pi, ctx, { view: "sessions" }),
  })
  registerMainViewKey({ key: "s", label: "sessions", group: "view", run: (ctx) => openBrowser(pi, ctx, { view: "sessions" }) })
  // Hidden dispatcher: shortcut contexts cannot switch or start sessions,
  // so the browser routes through this command, whose context can.
  pi.registerCommand("resume-open", {
    description: "Internal: switch to or start a session for the cue browser",
    handler: async (args, ctx) => {
      // Keep the inject args verbatim: a note may span lines.
      const [, verb = "", inject = ""] = /^\s*(\S*)\s*([\s\S]*?)\s*$/.exec(args)!
      if (verb === "new") {
        await ctx.newSession({
          withSession: async (nctx) => {
            if (inject) await nctx.sendUserMessage(`/cue:context:inject ${inject}`, { expandPromptTemplates: true })
          },
        })
        return
      }
      const path = args.trim()
      if (path) await ctx.switchSession(path)
    },
  })
  registerMainViewKey({ key: "a", label: "artifacts", group: "view", run: (ctx) => openArtifacts(pi, ctx) })
  registerMainViewKey({ key: "n", label: "new session in tmux", group: "act", run: (ctx) => newSessionFromMainView(pi, ctx, "tmux") })
  registerMainViewKey({ key: "shift+n", label: "new session here", group: "act", run: (ctx) => newSessionFromMainView(pi, ctx, "here") })
}
