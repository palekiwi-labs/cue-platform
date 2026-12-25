import type { Target } from "../lib/default-target"
/**
 * Full-screen cue browser: a list of contexts, or a list of artifacts
 * with an optional markdown preview beside or below it. One component holds
 * a stack of views, so drilling from a context into its artifacts and
 * stepping back keeps the earlier view's filter and selection.
 *
 * Data access and side effects arrive through BrowserDeps; this module
 * only renders and dispatches keys.
 */

import { readFileSync } from "node:fs"
import type { SessionRowsProgress } from "../lib/session-files"
import { saturationText } from "../lib/saturation-color"
import type { KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent"
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent"
import {
  type Component,
  fuzzyFilter,
  Input,
  Markdown,
  matchesKey,
  type KeyId,
  type OverlayHandle,
  sliceByColumn,
  type TUI,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui"
import { entryAddress, entryLink, fmtStamp, type LogEntry, logPreview, tracePath } from "./log"
import { ActionMenu, actionMenuWidth, ACTIONS_KEY, type MenuSection } from "./action-menu"
import { type Setting, SETTINGS_KEY, SettingsForm, settingsWidth } from "./settings-menu"
import { type Binding, findBinding, helpWidth, type KeyGroup, KeyHelp, keyName } from "./keymap"
import { centeredWindow, moveIndex } from "../../lib/tui/cursor"
import { ModalFilter } from "../../lib/tui/modal-filter"
import { KeyMenu, keyMenuWidth } from "../../lib/tui/key-menu"
import { clip as cutRow, contextLine, shownContexts, slugWidthFor, treeRows } from "./context-list"
import type { TaskCounts } from "../lib/task-counts"
import {
  ancestorsOf,
  artifactFilename,
  type ContextRow,
  collapseTree,
  CREATE_TYPES,
  filterRecent,
  pinnedFirst,
  ALL_TIME_DAYS,
  RECENCY_STEPS,
  recencyLabel,
  recencyIndex,
  relativeAge,
} from "./model"
import { buildTaskTree, createdAt, foldable, parentRow, recentArtifacts, type TaskTreeRow } from "./task-tree"
import type { StoreArtifact } from "../task-graph/graph"
import type { MutationResult, PickedField } from "../lib/mutations"
import { taskLine } from "../task-reader/row"
import { STATUS_COLORS } from "../task-reader/tasks"
import { FieldPicker, fieldPickerWidth } from "./field-picker"
import {
  fmtTokens,
  cwdMark,
  contextGroups,
  groupSessions,
  NO_CONTEXT,
  sessionColumns,
  columnWidths,
  taskText,
  type SessionListRow,
  type SessionRow,
  syntheticContext,
  transcript,
} from "./sessions"

export interface ContextRef {
  address: string
  slug: string
}

export interface BrowserDeps {
  /**
   * The whole context tree, in subtree recency order; archived ones on
   * request; narrowed to the root's or the project's subtree by `scope`.
   */
  loadContexts(archived: boolean, scope: BrowserScope): Promise<ContextRow[]>
  /** The virtual store root (`CUE_ROOT`), when one is set. */
  root(): string | undefined
  /** The current session's project, when it has one. */
  project(): string | undefined
  /** Outstanding task counts of the given context addresses. */
  loadTaskCounts(addresses: string[]): Promise<Map<string, TaskCounts>>
  /** Stored recency window in days for this project or repository, if any. */
  recencyDays(): number | undefined
  /** Remember the recency window for this project or repository. */
  saveRecencyDays(days: number): void
  /**
   * Artifacts to arrange the context's artifacts from: its own and,
   * when available, the rest of its scope, so referrers in sibling
   * contexts are found.
   */
  loadArtifacts(address: string): Promise<StoreArtifact[]>
  /** Set an artifact's status; resolves to what cue applied or its error. */
  setStatus(address: string, status: string): Promise<MutationResult>
  /** Set a task's priority; resolves to what cue applied or its error. */
  setPriority(address: string, priority: string): Promise<MutationResult>
  /** The session's active task, if any. */
  activeTask(): string | undefined
  /** Context linked to this session, if any. */
  sessionAddress(): string | undefined
  /** Pin or unpin a context; returns an error message on failure. */
  setPinned(address: string, pinned: boolean): Promise<string | undefined>
  /** Archive or unarchive a context; returns an error message on failure. */
  setArchived(address: string, archived: boolean): Promise<string | undefined>
  /** Link a context to the session without telling the model. */
  link(address: string): Promise<void>
  /** Why linking needs confirmation (an active task elsewhere), or undefined. */
  linkBlocker(address: string): string | undefined
  /** Set the session's active task; returns an error message on failure. */
  setTask(address: string): Promise<string | undefined>
  /** Suspend pi and edit a file in $EDITOR; resolves when it exits. */
  editFile(path: string): Promise<void>
  /** Open a file in a new tmux window; returns an error message on failure. */
  openInTmux(path: string): string | undefined
  /** Copy text to the system clipboard. */
  copy(text: string): Promise<void>
  /** Create an artifact; resolves to its path or an error message. */
  create(
    address: string,
    type: string,
    filename: string,
  ): Promise<{ path: string } | { error: string }>
  /**
   * Start a fresh pi session with the context injected, here or in a
   * new tmux window, focused on the selected task (if any); returns an
   * error message on failure.
   */
  newSession(address: string, target: Target, task?: string): string | undefined
  /**
   * Sessions in the browser's `scope`, newest first. `onProgress` receives the rows loaded
   * so far while the load runs.
   */
  loadSessions(scope: BrowserScope, onProgress?: SessionRowsProgress): Promise<SessionRow[]>
  /** Path of this pi's active session file. */
  currentSession(): string | undefined
  /** Working directory of this pi's active session and its repo scope. */
  currentCwd(): { cwd: string; scope?: string }
  /** Resume a session here or in tmux; returns an error message on failure. */
  resume(session: SessionRow, target: Target): string | undefined
  /** Delete a session file; resolves to what happened ("moved to trash"). */
  deleteSession(path: string): Promise<string>
  /** Clear every label in a session file. */
  clearLabels(path: string): void
  /** Create a child context; resolves to an error message on failure. */
  createContext(parent: string, slug: string): Promise<string | undefined>
  /** Store a session description (the active session included). */
  describeSession(path: string, text: string): Promise<void>
  /** Log entries of a context, newest first. */
  loadLog(address: string): Promise<LogEntry[]>
  /** Root of the cue store. */
  storeRoot(): string
}

export type { Target } from "../lib/default-target"

/** What the contexts and sessions views list: the whole store, a root's subtree, or the project's subtree. */
export type BrowserScope = "store" | "root" | "project"

/** Creation wizard: pick a type, then name the file. */
interface Wizard {
  context: ContextRef
  step: "type" | "name"
  typeIndex: number
  asPath: boolean
  input: Input
  error: string
}

export type BrowserStart =
  | { view: "contexts" }
  | { view: "artifacts"; context: ContextRef }
  | { view: "sessions" }
  | { view: "log"; context: ContextRef }

interface ContextsView {
  kind: "contexts"
  /** The scope the rows were loaded with, to reload when it changed. */
  scope: BrowserScope
  rows: ContextRow[]
  query: string
  selected: number
  loading: boolean
}

type ArtifactLayout = "tree" | "recent"

/** One row of the artifacts view: a tree node, or an artifact in the recent layout. */
type ArtifactListRow = TaskTreeRow | { kind: "recent"; key: string; artifact: StoreArtifact; depth: 0 }

interface ArtifactsView {
  kind: "artifacts"
  context: ContextRef
  rows: StoreArtifact[]
  layout: ArtifactLayout
  /** Tree keys whose fold state differs from the default. */
  toggled: Set<string>
  /** Unused: the artifacts view has no filter. */
  query: string
  selected: number
  loading: boolean
}

type SessionSubset = "recent" | "labeled"

interface SessionsView {
  kind: "sessions"
  /** Only this context's subtree, when opened from a context. */
  context?: ContextRef
  subset: SessionSubset
  /** The scope the rows were loaded with, to reload when it changed. */
  scope: BrowserScope
  contexts: ContextRow[]
  sessions: SessionRow[]
  query: string
  selected: number
  loading: boolean
}

interface LogView {
  kind: "log"
  context: ContextRef
  rows: LogEntry[]
  query: string
  selected: number
  loading: boolean
}

type View = ContextsView | ArtifactsView | SessionsView | LogView

type AddBinding = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra?: Partial<Binding>) => void

const NEXT_SUBSET: Record<SessionSubset, SessionSubset> = {
  recent: "labeled",
  labeled: "recent",
}


const TYPE_COLOR: Record<string, Parameters<Theme["fg"]>[0]> = {
  task: "accent",
  spec: "warning",
  plan: "success",
  note: "muted",
  trace: "dim",
  review: "error",
  bin: "dim",
  tmp: "dim",
}

/** Wrap YAML frontmatter in a fenced block so Markdown does not mangle it. */
export function previewMarkdown(text: string): string {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  if (!m) return text
  return "```yaml\n" + m[1] + "\n```\n" + text.slice(m[0].length)
}

const pad = (s: string, w: number): string =>
  truncateToWidth(s, w, "…", true)

/** Cut or pad a preview line to the pane, without an ellipsis: previews never wrap. */
const clip = (s: string, w: number): string => truncateToWidth(s, w, "", true)


/** Markdown render width for unwrapped previews: wider than any line. */
const UNWRAPPED_WIDTH = 2000

export class CueBrowser implements Component {
  private views: View[] = []
  private filter = new ModalFilter(new Input())
  private barCursor = false
  private hardwareCursorBefore = false
  private status = ""
  private previewScroll = 0
  private previewCache: { key: string; lines: string[] } | undefined
  private busy = false
  private showPreview = false
  /** View kinds whose preview sits below the list; toggled from the view menu. */
  private stacked = new Set<string>(["log"])
  private wizard: Wizard | undefined
  /** Contexts whose children are hidden; survives tab toggles. */
  private collapsed = new Set<string>()
  /** Outstanding tasks per context, filled in after the tree loads. */
  private taskCounts = new Map<string, TaskCounts>()
  /** Slug column width; only grows, so tab and filtering never shift it. */
  private slugWidth = 12
  /** Contexts whose sessions are folded; set up on the first sessions load. */
  private sessionFolds: Set<string> | undefined
  /** Sessions loaded once per browser; deletes edit this copy. */
  private sessionsCache: Promise<SessionRow[]> | undefined
  /** Rows and progress of the running sessions load, for views waiting on it. */
  private sessionsPartial: { rows: SessionRow[]; loaded: number; total: number } | undefined
  /** Sessions views waiting on the load, with their loaded context trees. */
  private sessionsWaiting = new Map<SessionsView, ContextRow[]>()
  private sessionsRun: object | undefined
  private confirmDelete: SessionRow | undefined
  /** Context awaiting confirmation to clear the active task and link. */
  private confirmLink: { address: string; reason: string } | undefined
  /** Session being described, with its own prompt on the bottom line. */
  private describing: { session: SessionRow; input: Input } | undefined
  /** Creating a child of this context, with its own prompt on the bottom line. */
  private creating: { parent: ContextRef; input: Input } | undefined
  private recencyStep: number
  /** Sessions listed flat, newest first, instead of grouped by context. */
  private sessionsFlat = true
  private contextsFlat = false
  /** Contexts view lists archived contexts too. */
  private showArchived = false
  /** Contexts view lists projects only (kind: project). */
  private projectsOnly = false
  /** What the contexts and sessions views list; S toggles repo and root. */
  private scope: BrowserScope = "store"

  constructor(
    private tui: TUI,
    private theme: Theme,
    private kb: KeybindingsManager,
    private deps: BrowserDeps,
    private done: () => void,
    start: BrowserStart,
  ) {
    const close = done
    this.done = () => {
      this.restoreCursor()
      close()
    }
    this.scope = this.scopes()[0]!
    this.recencyStep = recencyIndex(deps.recencyDays())
    if (start.view === "contexts") this.pushContexts()
    else if (start.view === "sessions") this.pushSessions()
    else if (start.view === "log") this.pushLog(start.context)
    else this.pushArtifacts(start.context)
  }

  private get view(): View {
    return this.views[this.views.length - 1]!
  }

  private get input(): Input {
    return this.filter.input
  }

  /** Every view with a filter is modal; the artifacts view has none. */
  private syncModal(): void {
    this.filter.modal = this.view.kind !== "artifacts"
  }

  private get recencyDays(): number {
    return RECENCY_STEPS[this.recencyStep]!
  }

  private pushContexts(): void {
    const v: ContextsView = {
      kind: "contexts", scope: this.scope, rows: [], query: "", selected: 0, loading: true,
    }
    this.views.push(v)
    this.filter.mode = "normal"
    this.input.setValue("")
    void this.loadContexts(v)
  }

  private pushArtifacts(context: ContextRef): void {
    const v: ArtifactsView = {
      kind: "artifacts", context, rows: [], layout: "tree", toggled: new Set(),
      query: "", selected: 0, loading: true,
    }
    this.views.push(v)
    this.filter.mode = "normal"
    this.input.setValue("")
    void this.loadArtifacts(v)
  }

  /**
   * Load rows, then select `keep` when it is shown, else the session's
   * context.
   */
  private async loadContexts(v: ContextsView, keep?: string): Promise<void> {
    v.loading = true
    v.scope = this.scope
    v.rows = pinnedFirst(await this.deps.loadContexts(this.showArchived, this.scope))
    v.loading = false
    this.growSlugWidth(v.rows)
    if (!(keep && this.selectContext(v, keep)) && v.query === "") this.selectHere(v)
    this.refresh()
    const rows = v.rows
    void this.deps.loadTaskCounts(rows.map((r) => r.address)).then((counts) => {
      if (v.rows !== rows) return
      this.taskCounts = counts
      this.refresh()
    }, () => {})
  }

  private selectHere(v: ContextsView): void {
    const here = this.deps.sessionAddress()
    if (here) this.selectContext(v, here)
  }

  /** Widen (+1) or narrow (-1) the recency window, wrapping; kept per repository. */
  private stepRecency(delta: number): void {
    const v = this.view
    const n = RECENCY_STEPS.length
    const next = (this.recencyStep + delta + n) % n
    const keep = v.kind === "contexts" ? this.selectedContext()?.address : undefined
    this.recencyStep = next
    this.deps.saveRecencyDays(this.recencyDays)
    if (v.kind === "contexts") {
      if (!(keep && this.selectContext(v, keep))) v.selected = 0
    } else if (v.kind === "sessions") {
      if (v.subset !== "recent") v.subset = "recent"
      v.selected = 0
    } else if (v.kind === "log") {
      v.selected = 0
    }
    this.notify(`recency window: ${recencyLabel(this.recencyDays)}`)
    this.refresh()
  }

  private selectContext(v: ContextsView, address: string): boolean {
    const i = this.shownContexts(v).findIndex((r) => r.address === address)
    if (i >= 0) v.selected = i
    return i >= 0
  }

  private growSlugWidth(rows: ContextRow[]): void {
    this.slugWidth = slugWidthFor(rows, this.collapsed, this.slugWidth)
  }

  private pushSessions(context?: ContextRef): void {
    const v: SessionsView = {
      kind: "sessions", scope: this.scope, context,
      subset: "recent", contexts: [], sessions: [], query: "",
      selected: 0, loading: true,
    }
    this.views.push(v)
    this.filter.mode = "normal"
    this.input.setValue("")
    void this.loadSessions(v, true)
  }

  private async loadSessions(v: SessionsView, focus = false): Promise<void> {
    v.loading = true
    v.scope = this.scope
    const cache = this.sessionsLoad()
    const contexts = await this.deps.loadContexts(false, this.scope).then(pinnedFirst)
    if (this.sessionsPartial) {
      this.setSessions(v, contexts, this.sessionsPartial.rows)
      this.refresh()
    }
    this.sessionsWaiting.set(v, contexts)
    let sessions: SessionRow[]
    try {
      sessions = await cache
    } finally {
      if (this.sessionsWaiting.get(v) === contexts) this.sessionsWaiting.delete(v)
    }
    this.setSessions(v, contexts, sessions)
    v.loading = false
    const here = this.deps.sessionAddress()
    if (!this.sessionFolds) {
      this.sessionFolds = new Set(sessions.map((s) => s.address ?? NO_CONTEXT))
      if (here) this.sessionFolds.delete(here)
    }
    if (v.context && focus) this.sessionFolds.delete(v.context.address)
    if (focus) {
      const rows = this.shownSessions(v)
      const current = this.deps.currentSession()
      let i = rows.findIndex((r) => r.kind === "session" && r.session.path === current)
      if (i < 0) i = rows.findIndex((r) => r.kind === "context" && r.context.address === here)
      if (i >= 0) v.selected = i
      this.previewScroll = Number.MAX_SAFE_INTEGER
    }
    this.refresh()
  }

  /**
   * Jumps outside the contexts view: sessions, log or
   * artifacts of the view's context (the highlighted session's in the
   * sessions view). Artifacts and log replace each other so esc returns
   * past both.
   */
  private jumpTo(kind: "sessions" | "log" | "artifacts"): void {
    const v = this.view
    const context = v.kind === "sessions"
      ? this.actionContext()
      : v.kind === "contexts" ? undefined : v.context
    if (!context) {
      this.notify(v.kind === "sessions" ? "this session has no cue context" : "no context")
      return this.tui.requestRender()
    }
    if (v.kind === "log" || v.kind === "artifacts") this.views.pop()
    if (kind === "sessions") this.pushSessions(context)
    else if (kind === "artifacts") this.pushArtifacts(context)
    else this.pushLog(context)
  }

  private pushLog(context: ContextRef): void {
    const v: LogView = {
      kind: "log", context, rows: [], query: "", selected: 0,
      loading: true,
    }
    this.views.push(v)
    this.filter.mode = "normal"
    this.input.setValue("")
    this.status = ""
    void this.loadLog(v)
  }

  private async loadLog(v: LogView): Promise<void> {
    v.loading = true
    v.rows = await this.deps.loadLog(v.context.address)
    v.loading = false
    this.refresh()
  }

  private async loadArtifacts(v: ArtifactsView, keep?: string): Promise<void> {
    v.loading = true
    const first = v.rows.length === 0
    const key = keep ?? this.shownArtifacts(v)[v.selected]?.key
    v.rows = await this.deps.loadArtifacts(v.context.address)
    v.loading = false
    const rows = this.shownArtifacts(v)
    const at = key ? rows.findIndex((r) => r.key === key) : -1
    if (at >= 0) v.selected = at
    else if (first) {
      const active = this.deps.activeTask?.()
      const i = active ? rows.findIndex((r) => r.kind === "task" && r.task.address === active) : -1
      if (i >= 0) v.selected = i
    }
    this.refresh()
  }

  /** The cached sessions, starting a load that feeds waiting views when there is none. */
  private sessionsLoad(): Promise<SessionRow[]> {
    if (this.sessionsCache) return this.sessionsCache
    const run = {}
    this.sessionsRun = run
    this.sessionsPartial = undefined
    const load = this.deps.loadSessions(this.scope, (loaded, total, partial) => {
      if (this.sessionsRun !== run) return
      this.sessionsPartial = { rows: partial ?? this.sessionsPartial?.rows ?? [], loaded, total }
      if (partial) for (const [w, contexts] of this.sessionsWaiting) this.setSessions(w, contexts, partial)
      this.refresh()
    })
    this.sessionsCache = load
    void load.finally(() => {
      if (this.sessionsRun === run) this.sessionsPartial = undefined
    }).catch(() => {})
    return load
  }

  /** Show `sessions` in `v`, limited to the view's context subtree. */
  private setSessions(v: SessionsView, contexts: ContextRow[], sessions: SessionRow[]): void {
    v.contexts = contexts
    v.sessions = sessions
    if (!v.context) return
    // The context's subtree: its row and every deeper row after it.
    const i = contexts.findIndex((c) => c.address === v.context!.address)
    let j = i + 1
    while (i >= 0 && j < contexts.length && contexts[j]!.depth > contexts[i]!.depth) j++
    v.contexts = i >= 0 ? contexts.slice(i, j) : []
    const keep = new Set(v.contexts.map((c) => c.address))
    v.sessions = sessions.filter((s) => s.address !== undefined && keep.has(s.address))
  }

  private refresh(): void {
    this.previewCache = undefined
    this.tui.requestRender()
  }

  // ---- filtering -------------------------------------------------------

  private shownContexts(v: ContextsView): ContextRow[] {
    // With a query, fuzzy matches over the recency-filtered set, flat.
    return shownContexts(v.rows, v.query, this.treeRows(v), this.collapsed, this.contextsFlat)
  }

  private now(): number {
    return Math.floor(Date.now() / 1000)
  }

  private treeRows(v: ContextsView): ContextRow[] {
    return treeRows(v.rows, this.recencyDays !== ALL_TIME_DAYS, this.now(), this.recencyDays, this.projectsOnly)
  }

  /** Contexts to group sessions under: recent ones count session activity too. */
  private sessionContexts(v: SessionsView): ContextRow[] {
    if (v.subset !== "recent") return v.contexts
    const newest = new Map<string, number>()
    for (const s of v.sessions) {
      if (s.address && s.modified > (newest.get(s.address) ?? 0)) newest.set(s.address, s.modified)
    }
    return filterRecent(v.contexts, this.now(), this.recencyDays, newest)
  }

  private shownSessions(v: SessionsView): SessionListRow[] {
    const flat = (list: SessionRow[]): SessionListRow[] => list
      .sort((a, b) => b.modified - a.modified)
      .map((session) => ({ kind: "session", session, context: this.contextOf(v, session) }))
    if (v.subset === "labeled") {
      const labeled = v.sessions.filter((s) => s.label !== undefined)
      return flat(v.query.trim() === "" ? labeled : this.matchSessions(v, labeled))
    }
    const orphans = (this.recencyDays === ALL_TIME_DAYS || this.scope !== "store") && !v.context
    if (this.sessionsFlat && v.query.trim() === "") {
      // Newest first across contexts; recent keeps the window by session time.
      const since = this.recencyDays === ALL_TIME_DAYS ? -Infinity : this.now() - this.recencyDays * 86400
      const pool = groupSessions(v.contexts, v.sessions, new Set(), orphans)
        .flatMap((r) => (r.kind === "session" ? [r.session] : []))
      return flat(v.subset === "recent" ? pool.filter((s) => s.modified >= since) : pool)
    }
    if (v.query.trim() === "") {
      return contextGroups(groupSessions(this.sessionContexts(v), v.sessions, this.sessionFolds ?? new Set(), orphans))
    }
    // A query searches every session of the grouping, folded or not, and lists them flat.
    const pool = groupSessions(v.contexts, v.sessions, new Set(), !v.context)
      .flatMap((r) => (r.kind === "session" ? [r.session] : []))
    return flat(this.matchSessions(v, pool))
  }

  private matchSessions(v: SessionsView, list: SessionRow[]): SessionRow[] {
    return fuzzyFilter(list, v.query, (s) =>
      `${this.contextOf(v, s).slug} ${s.task ? taskText(s.task) : ""} ${s.description} ${s.label ?? ""}`)
  }

  private contextOf(v: SessionsView, s: SessionRow): ContextRow {
    const address = s.address ?? NO_CONTEXT
    return v.contexts.find((c) => c.address === address) ?? syntheticContext(address)
  }

  private shownLog(v: LogView): LogEntry[] {
    const rows = this.recencyDays !== ALL_TIME_DAYS
      ? v.rows.filter((e) => e.timestamp >= Date.now() - this.recencyDays * 86400_000)
      : v.rows
    const q = v.query.trim()
    return q === "" ? rows : fuzzyFilter(rows, q, (e) => e.title)
  }

  private selectedLog(): LogEntry | undefined {
    const v = this.view
    return v.kind === "log" ? this.shownLog(v)[v.selected] : undefined
  }

  private selectedSessionRow(): SessionListRow | undefined {
    const v = this.view
    return v.kind === "sessions" ? this.shownSessions(v)[v.selected] : undefined
  }

  /** The highlighted session, or a context row's newest session. */
  private selectedSession(): SessionRow | undefined {
    const r = this.selectedSessionRow()
    return r?.kind === "session" ? r.session : r?.sessions[0]
  }

  private shownArtifacts(v: ArtifactsView): ArtifactListRow[] {
    if (v.layout === "recent") {
      return recentArtifacts(v.rows, v.context.address)
        .map((artifact) => ({ kind: "recent" as const, key: `recent>${artifact.address}`, artifact, depth: 0 as const }))
    }
    return buildTaskTree(v.rows, v.context.address, v.toggled)
  }

  private toggleFold(v: ArtifactsView, key: string): void {
    if (!v.toggled.delete(key)) v.toggled.add(key)
    const i = this.shownArtifacts(v).findIndex((r) => r.key === key)
    if (i >= 0) v.selected = i
    this.refresh()
  }

  /** space: fold or unfold the highlighted node, else the node it sits under. */
  private onFoldArtifact(v: ArtifactsView): void {
    const rows = this.shownArtifacts(v)
    const r = rows[v.selected]
    if (!r || v.layout !== "tree") return
    if (r.kind !== "recent" && foldable(r)) return this.toggleFold(v, r.key)
    const p = parentRow(rows as TaskTreeRow[], v.selected)
    if (p >= 0) this.toggleFold(v, rows[p]!.key)
  }

  /** left/h: fold an open node, else move to the node above it. */
  private onCloseArtifact(v: ArtifactsView): void {
    const rows = this.shownArtifacts(v)
    const r = rows[v.selected]
    if (!r || v.layout !== "tree" || r.kind === "recent") return
    if (foldable(r) && !("folded" in r && r.folded)) return this.toggleFold(v, r.key)
    const p = parentRow(rows as TaskTreeRow[], v.selected)
    if (p >= 0) v.selected = p
    this.refresh()
  }

  /** right/l on a folded node: unfold it. */
  private onOpenFold(v: ArtifactsView): boolean {
    const r = this.shownArtifacts(v)[v.selected]
    if (!r || r.kind === "recent" || !foldable(r) || !("folded" in r) || !r.folded) return false
    this.toggleFold(v, r.key)
    return true
  }

  /** z: fold every section and task, or unfold everything when all are folded. */
  private onFoldArtifactsAll(v: ArtifactsView): void {
    if (v.layout !== "tree") return
    const cur = this.shownArtifacts(v)[v.selected]
    const all = buildTaskTree(v.rows, v.context.address, new Set())
    const open = buildTaskTree(v.rows, v.context.address, v.toggled).filter((r) => foldable(r) && "folded" in r && !r.folded)
    v.toggled.clear()
    if (open.length > 0) {
      for (const r of all) if (foldable(r) && "folded" in r && !r.folded) v.toggled.add(r.key)
    } else {
      const unfoldAll = (): void => {
        for (;;) {
          const shut = buildTaskTree(v.rows, v.context.address, v.toggled).filter((r) => foldable(r) && "folded" in r && r.folded)
          if (shut.length === 0) return
          for (const r of shut) v.toggled.add(r.key)
        }
      }
      unfoldAll()
    }
    const rows = this.shownArtifacts(v)
    let i = cur ? rows.findIndex((r) => r.key === cur.key) : -1
    if (i < 0 && cur) {
      const section = cur.kind === "recent" ? undefined : rows.find((r) => r.kind === "section" && cur.key.length > 0)
      i = section ? rows.indexOf(section) : 0
    }
    v.selected = Math.max(0, i)
    this.refresh()
  }

  /** t: switch between the task tree and the recent list, keeping the highlighted artifact. */
  private toggleArtifactLayout(v: ArtifactsView): void {
    const cur = this.shownArtifacts(v)[v.selected]
    const address = cur && "artifact" in cur ? cur.artifact.address : undefined
    v.layout = v.layout === "tree" ? "recent" : "tree"
    const rows = this.shownArtifacts(v)
    const i = address ? rows.findIndex((r) => "artifact" in r && r.artifact.address === address) : -1
    v.selected = Math.max(0, i)
    this.refresh()
  }

  private shownCount(): number {
    const v = this.view
    if (v.kind === "sessions") return this.shownSessions(v).length
    if (v.kind === "log") return this.shownLog(v).length
    return v.kind === "contexts"
      ? this.shownContexts(v).length
      : this.shownArtifacts(v).length
  }

  private selectedContext(): ContextRow | undefined {
    const v = this.view
    return v.kind === "contexts" ? this.shownContexts(v)[v.selected] : undefined
  }

  private selectedArtifact(): StoreArtifact | undefined {
    const v = this.view
    if (v.kind !== "artifacts") return undefined
    const r = this.shownArtifacts(v)[v.selected]
    return r && "artifact" in r ? r.artifact : undefined
  }

  private artifactPath(a: StoreArtifact): string {
    return `${this.deps.storeRoot().replace(/\/+$/, "")}/${a.address}`
  }

  private selectedPath(): string | undefined {
    const e = this.selectedLog()
    if (e) return tracePath(e, this.deps.storeRoot()) ?? undefined
    const a = this.selectedArtifact()
    return this.selectedContext()?.path ?? (a ? this.artifactPath(a) : undefined)
  }

  private selectedAddress(): string | undefined {
    const c = this.selectedContext()
    if (c) return c.address
    const s = this.selectedSessionRow()
    if (s) return s.context.address || undefined
    const v = this.view
    if (v.kind === "log") return v.context.address
    return this.selectedArtifact()?.address
  }

  /** The context actions apply to: the highlighted one, or the view's. */
  private actionContext(): ContextRef | undefined {
    const c = this.selectedContext()
    if (c) return { address: c.address, slug: c.slug }
    const s = this.selectedSessionRow()
    if (s) return s.context.address ? { address: s.context.address, slug: s.context.slug } : undefined
    const v = this.view
    return v.kind === "artifacts" || v.kind === "log" ? v.context : undefined
  }

  private previewShown(): boolean {
    return this.view.kind !== "contexts" && this.view.kind !== "artifacts" && this.showPreview
  }

  /** Sessions previews open at the end, where the conversation left off. */
  private previewStart(): number {
    return this.view.kind === "sessions" ? Number.MAX_SAFE_INTEGER : 0
  }

  private notify(msg: string): void {
    this.status = msg
    this.tui.requestRender()
  }

  // ---- input -----------------------------------------------------------

  /**
   * The key table of the current view, in dispatch order. Bindings whose
   * condition does not hold are left out, so they are neither dispatched
   * nor listed in the help popup.
   */
  private bindings(): Binding[] {
    const v = this.view
    if (v.kind === "artifacts") return this.artifactBindings(v)
    if (v.kind === "log") return this.logBindings(v)
    const out: Binding[] = []
    const add = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra: Partial<Binding> = {}) =>
      out.push({ keys: Array.isArray(keys) ? keys : [keys], label, group, run: () => void run(), ...extra })
    const key = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra: Partial<Binding> = {}) =>
      add(keys, label, group, run, { mode: "normal", ...extra })
    const m = (menu: MenuSection): Partial<Binding> => ({ menu })

    this.navBindings(add, key)
    if (v.kind === "contexts") {
      const tree = !this.contextsFlat && v.query.trim() === ""
      key("r", "resume in tmux", "act", () => this.onResumeContext("tmux"), { ...m("act") })
      key("shift+r", "resume here", "act", () => this.onResumeContext("here"), { display: "R", ...m("act") })
      key("n", "new session in tmux", "act", () => this.onNewSession("tmux"), { ...m("act") })
      key("shift+n", "new session here", "act", () => this.onNewSession("here"), { display: "N", ...m("act") })
      key("e", "open in tmux", "act", () => this.onOpen(undefined, "tmux"), { ...m("open") })
      key("shift+e", "open here", "act", () => this.onOpen(undefined, "here"), { display: "E", ...m("open") })
      key("a", "artifacts", "navigate", this.pushFromContext((c) => this.pushArtifacts(c)), m("open"))
      key("shift+s", "sessions", "navigate", this.pushFromContext((c) => this.pushSessions(c)), { display: "S", ...m("open") })
      key("b", "log", "navigate", this.pushFromContext((c) => this.pushLog(c)), m("open"))
      if (tree) {
        add("left", "fold / parent", "navigate", () => this.onContextLeft(v), { display: "left/right" })
        add("right", "unfold", "navigate", () => this.onContextRight(v), { hidden: true })
        key("space", "fold", "view", () => this.onToggleCollapse(v), m("view"))
        key("z", "fold all", "view", () => this.onCollapseAll(v), m("view"))
      } else {
        key("f", "reveal in tree", "view", () => this.onReveal(v), m("view"))
      }
      key("c", "create child context", "act", () => this.startCreateContext(), m("act"))
      key("l", "link session", "act", () => this.onLink(), m("act"))
      key("p", "projects only/all", "view", () => this.onToggleProjects(v), m("view"))
      key("shift+p", "pin", "act", () => this.onTogglePin(v), { display: "P", ...m("act") })
      key("x", "archive", "act", () => this.onToggleArchive(v), m("act"))
    } else {
      key("r", "resume in tmux", "act", () => this.onResume(undefined, "tmux"), { ...m("act") })
      key("shift+r", "resume here", "act", () => this.onResume(undefined, "here"), { display: "R", ...m("act") })
      key("n", "new session in tmux", "act", () => this.onNewSession("tmux"), { ...m("act") })
      key("shift+n", "new session here", "act", () => this.onNewSession("here"), { display: "N", ...m("act") })
      key("a", "artifacts", "navigate", () => this.jumpTo("artifacts"), m("open"))
      key("b", "log", "navigate", () => this.jumpTo("log"), m("open"))
      add("tab", "window/labeled", "view", () => {
        v.subset = NEXT_SUBSET[v.subset]
        v.selected = 0
        this.previewScroll = this.previewStart()
        return this.loadSessions(v)
      }, { mode: "normal" })
      if (!this.sessionsFlat && v.subset !== "labeled" && v.query.trim() === "") {
        add("left", "fold / context", "navigate", () => this.onSessionsLeft(v), { display: "left/right" })
        add("right", "unfold", "navigate", () => this.onSessionsRight(v), { hidden: true })
        key("space", "fold", "view", () => this.onFoldSessions(v), m("view"))
        key("z", "fold all", "view", () => this.onFoldSessionsAll(v), m("view"))
      }
      key("l", "link to context", "act", () => this.onLink(), m("act"))
      key("d", "describe", "act", () => this.onDescribe(), m("act"))
      key("u", "unlabel", "act", () => this.onClearLabel(), m("act"))
      key("shift+d", "delete", "act", () => this.onDelete(), { display: "D", ...m("act") })
      this.previewBindings(add)
    }
    key("y", "copy address", "copy", () => this.onCopy("address"), { ...m("copy") })
    key("shift+y", "copy path", "copy", () => this.onCopy("path"), { display: "Y", ...m("copy") })
    key("s", "cycle scope", "view", () => {
      const scopes = this.scopes()
      this.scope = scopes[(scopes.indexOf(this.scope) + 1) % scopes.length]!
      this.reloadIfScopeChanged()
    }, m("view"))
    add("ctrl+up", "recency wider/narrower", "view", () => this.stepRecency(1), { display: "ctrl+up/down" })
    add("ctrl+down", "narrow recency", "view", () => this.stepRecency(-1), { hidden: true })
    key("v", "view menu", "view", () => this.showViewMenu())
    this.tailBindings(add, out)
    return out
  }

  /** Movement, back and filter entry shared by the filtered views. */
  private navBindings(add: AddBinding, key: AddBinding): void {
    const move = (delta: number, wrap = false) => {
      this.view.selected = moveIndex(this.view.selected, this.shownCount(), delta, wrap)
      this.previewScroll = this.previewStart()
      this.refresh()
    }
    const page = Math.max(1, this.bodyHeight() - 1)
    const kbKeys = (id: string) => this.kb.getKeys(id as any) as KeyId[]
    const back = this.views.length > 1 ? "back" : "close"
    add("escape", back, "navigate", () => this.back(), { display: "q/esc" })
    key("q", back, "navigate", () => this.back(), { hidden: true })
    add(kbKeys("tui.select.up"), "move", "navigate", () => move(-1, true), { display: "up/down" })
    add(kbKeys("tui.select.down"), "down", "navigate", () => move(1, true), { hidden: true })
    add(kbKeys("tui.select.pageUp"), "page up", "navigate", () => move(-page))
    add(kbKeys("tui.select.pageDown"), "page down", "navigate", () => move(page))
    add("home", "top", "navigate", () => move(-Infinity), { hidden: true })
    add("end", "bottom", "navigate", () => move(Infinity), { hidden: true })
    key("g", "top", "navigate", () => move(-Infinity), { display: "g/home" })
    key("shift+g", "bottom", "navigate", () => move(Infinity), { display: "G/end" })
    add([], "filter", "navigate", () => {}, { mode: "normal", display: "/ or i", run: undefined })
  }

  private previewBindings(add: AddBinding): void {
    if (!this.showPreview) return
    const page = Math.max(1, this.bodyHeight() - 1)
    add("shift+down", "preview down", "view", () => this.scrollPreview(Math.floor(page / 2)))
    add("shift+up", "preview up", "view", () => this.scrollPreview(-Math.floor(page / 2)))
    add("ctrl+home", "preview top", "view", () => this.scrollTo(0))
    add("ctrl+end", "preview bottom", "view", () => this.scrollTo(Number.MAX_SAFE_INTEGER))
  }

  private tailBindings(add: AddBinding, out: Binding[]): void {
    if (out.some((b) => b.menu)) add(ACTIONS_KEY, "actions", "view", () => this.showActions())
    add(SETTINGS_KEY, "settings", "view", () => this.showSettings())
    add("?", "keys", "view", () => this.showHelp(), { mode: "normal" })
    this.viewMenuRows(out)
  }

  /** Display-only help rows for the keys inside the v menu. */
  private viewMenuRows(out: Binding[]): void {
    if (!out.some((b) => b.keys.includes("v"))) return
    for (const b of this.viewMenuBindings()) {
      out.push({ keys: [], label: b.label, group: "view", display: `v ${keyName(b)}` })
    }
  }

  /** Bindings of the v popup: settings of the current view, one key each. */
  private viewMenuBindings(): Binding[] {
    const v = this.view
    const out: Binding[] = []
    const add = (key: KeyId, label: string, run: () => unknown, display?: string) =>
      out.push({ keys: [key], label, group: "view", run: () => void run(), display })
    if (v.kind === "contexts") {
      add("t", "tree/flat", () => {
        const keep = this.selectedContext()?.address
        this.contextsFlat = !this.contextsFlat
        v.selected = 0
        if (keep) this.selectContext(v, keep)
        this.refresh()
      })
      add("a", "show/hide archived", () => {
        this.showArchived = !this.showArchived
        return this.loadContexts(v, this.selectedContext()?.address)
      })
    } else if (v.kind === "sessions" || v.kind === "log") {
      if (v.kind === "sessions") add("t", "tree/flat", () => {
        this.sessionsFlat = !this.sessionsFlat
        v.selected = 0
        this.previewScroll = this.previewStart()
        this.refresh()
      })
      add("p", "preview on/off", () => {
        this.showPreview = !this.showPreview
        this.refresh()
      })
      add("o", "preview beside/below", () => {
        if (!this.stacked.delete(v.kind)) this.stacked.add(v.kind)
        this.refresh()
      })
    } else if (v.kind === "artifacts") {
      add("t", "task tree/recent list", () => this.toggleArtifactLayout(v))
    }
    add("r", "reload", () => this.reload())
    return out
  }

  private showViewMenu(): void {
    const bindings = this.viewMenuBindings()
    const title = `view: ${this.view.kind}`
    let handle: OverlayHandle | undefined
    const menu = new KeyMenu(this.theme, title, bindings, () => {
      handle?.hide()
      this.tui.requestRender()
    })
    const wrapped: Component = {
      render: (w) => menu.render(w),
      invalidate: () => menu.invalidate(),
      handleInput: (data) => {
        menu.handleInput(data)
        this.tui.requestRender()
      },
    }
    handle = this.tui.showOverlay(wrapped, { anchor: "center", width: keyMenuWidth(bindings, title) })
    this.tui.requestRender()
  }

  /**
   * Key table of the log view: its modifier chords stay until the view
   * gets its own single-letter design.
   */
  private logBindings(v: LogView): Binding[] {
    const out: Binding[] = []
    const add = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra: Partial<Binding> = {}) =>
      out.push({ keys: Array.isArray(keys) ? keys : [keys], label, group, run: () => void run(), ...extra })
    const key = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra: Partial<Binding> = {}) =>
      add(keys, label, group, run, { mode: "normal", ...extra })
    const m = (menu: MenuSection): Partial<Binding> => ({ menu })
    this.navBindings(add, key)
    key("e", "open trace in tmux", "act", () => this.onOpen(undefined, "tmux"), { ...m("open") })
    key("shift+e", "open trace here", "act", () => this.onOpen(undefined, "here"), { display: "E", ...m("open") })
    key("n", "new session in tmux", "act", () => this.onNewSession("tmux"), { ...m("act") })
    key("shift+n", "new session here", "act", () => this.onNewSession("here"), { display: "N", ...m("act") })
    key("y", "copy address", "copy", () => this.onCopyLog("address"), { ...m("copy") })
    key("shift+y", "copy link", "copy", () => this.onCopyLog("link"), { display: "Y", ...m("copy") })
    key("a", "artifacts", "navigate", () => this.jumpTo("artifacts"), m("open"))
    key("shift+s", "sessions", "navigate", () => this.jumpTo("sessions"), { display: "S", ...m("open") })
    add("ctrl+up", "recency wider/narrower", "view", () => this.stepRecency(1), { display: "ctrl+up/down" })
    add("ctrl+down", "narrow recency", "view", () => this.stepRecency(-1), { hidden: true })
    key("v", "view menu", "view", () => this.showViewMenu())
    this.previewBindings(add)
    this.tailBindings(add, out)
    return out
  }

  /**
   * Key table of the artifacts view. The view has no filter, so plain
   * letters are commands, in the spirit of a modal editor's normal mode.
   */
  private artifactBindings(v: ArtifactsView): Binding[] {
    const out: Binding[] = []
    const add = (keys: KeyId | KeyId[], label: string, group: KeyGroup, run: () => unknown, extra: Partial<Binding> = {}) =>
      out.push({ keys: Array.isArray(keys) ? keys : [keys], label, group, run: () => void run(), ...extra })
    const m = (menu: MenuSection): Partial<Binding> => ({ menu })
    const n = () => this.shownArtifacts(v).length
    const move = (delta: number) => {
      v.selected = Math.max(0, Math.min(Math.max(0, n() - 1), v.selected + delta))
      this.refresh()
    }
    const page = Math.max(1, this.bodyHeight() - 1)
    const tree = v.layout === "tree"
    const onTask = this.selectedArtifact()?.type === "task"

    add(["escape", "q"], this.views.length > 1 ? "back" : "close", "navigate", () => this.back(), { display: "q/esc" })
    add("down", "move", "navigate", () => move(1), { display: "up/down" })
    add("up", "up", "navigate", () => move(-1), { hidden: true })
    add(["home", "g"], "top", "navigate", () => move(-Infinity), { display: "g/home" })
    add(["end", "shift+g"], "bottom", "navigate", () => move(Infinity), { display: "G/end" })
    add("pageDown", "page down", "navigate", () => move(Math.floor(page / 2)))
    add("pageUp", "page up", "navigate", () => move(-Math.floor(page / 2)))
    if (tree) {
      add("left", "fold / up a level", "navigate", () => this.onCloseArtifact(v), { display: "left/right" })
      add("right", "unfold", "navigate", () => { if (!this.onOpenFold(v)) move(1) }, { hidden: true })
      add("space", "fold", "view", () => this.onFoldArtifact(v), m("view"))
      add("z", "fold all", "view", () => this.onFoldArtifactsAll(v), m("view"))
    }
    add("e", "open in tmux", "act", () => this.onEnterArtifact(v, "tmux"), { ...m("open") })
    add("shift+e", "open here", "act", () => this.onEnterArtifact(v, "here"), { display: "E", ...m("open") })
    const session = onTask ? "new session on task" : "new session"
    add("n", `${session} in tmux`, "act", () => this.onNewSession("tmux"), { ...m("act") })
    add("shift+n", `${session} here`, "act", () => this.onNewSession("here"), { display: "N", ...m("act") })
    add("shift+s", "status", "act", () => this.onPickField(v, "status"), { display: "S", ...m("act") })
    add("shift+p", "priority", "act", () => this.onPickField(v, "priority"), { display: "P", ...m("act") })
    add("l", "set active task", "act", () => this.onSetTask(), m("act"))
    add("c", "create artifact", "act", () => this.startWizard(), m("act"))
    add("y", "copy address", "copy", () => this.onCopy("address"), { ...m("copy") })
    add("shift+y", "copy path", "copy", () => this.onCopy("path"), { display: "Y", ...m("copy") })
    add("b", "log", "navigate", () => this.jumpTo("log"), m("open"))
    add("v", "view menu", "view", () => this.showViewMenu())
    add(ACTIONS_KEY, "actions", "view", () => this.showActions())
    add(SETTINGS_KEY, "settings", "view", () => this.showSettings())
    add("?", "keys", "view", () => this.showHelp())
    this.viewMenuRows(out)
    return out
  }

  /** e/E: open the artifact, or fold the highlighted section or group. */
  private async onEnterArtifact(v: ArtifactsView, target: Target): Promise<void> {
    const r = this.shownArtifacts(v)[v.selected]
    if (!r) return
    if (r.kind === "section" || r.kind === "group") return this.toggleFold(v, r.key)
    await this.onOpen(undefined, target)
  }

  private pushFromContext(push: (c: ContextRef) => void): () => void {
    return () => {
      const c = this.selectedContext()
      if (c) push({ address: c.address, slug: c.slug })
    }
  }

  /** left in the contexts tree: fold an open node, else go to its parent. */
  private onContextLeft(v: ContextsView): void {
    const c = this.selectedContext()
    if (!c) return
    const tree = this.treeRows(v)
    const i = tree.findIndex((r) => r.address === c.address)
    const open = i >= 0 && (tree[i + 1]?.depth ?? 0) > tree[i]!.depth && !this.collapsed.has(c.address)
    if (open) return this.onToggleCollapse(v)
    const parent = ancestorsOf(tree, c.address).at(-1)
    if (parent && this.selectContext(v, parent)) this.refresh()
  }

  /** right in the contexts tree: unfold a folded node. */
  private onContextRight(v: ContextsView): void {
    const c = this.selectedContext()
    if (c && this.collapsed.has(c.address)) this.onToggleCollapse(v)
  }

  /** left in the sessions tree: fold an open context, or go to a session's context. */
  private onSessionsLeft(v: SessionsView): void {
    const r = this.selectedSessionRow()
    if (!r) return
    if (r.kind === "context") {
      if (r.sessions.length > 0 && !this.sessionFolds?.has(r.context.address)) this.onFoldSessions(v)
      return
    }
    const i = this.shownSessions(v).findIndex((x) => x.kind === "context" && x.context.address === r.context.address)
    if (i >= 0) v.selected = i
    this.refresh()
  }

  /** right in the sessions tree: unfold a folded context. */
  private onSessionsRight(v: SessionsView): void {
    const r = this.selectedSessionRow()
    if (r?.kind === "context" && this.sessionFolds?.has(r.context.address)) this.onFoldSessions(v)
  }

  /** S / P: pick a new status or priority for the highlighted task. */
  private onPickField(v: ArtifactsView, field: PickedField): void {
    const a = this.selectedArtifact()
    if (!a) return
    if (a.type !== "task") return this.notify(`${field} is set on tasks only`)
    const fallback = field === "status" ? "open" : "normal"
    const current = typeof a.frontmatter[field] === "string" ? (a.frontmatter[field] as string) : fallback
    let handle: OverlayHandle | undefined
    const picker = new FieldPicker(this.theme, field, a.name, current, (value) => {
      handle?.hide()
      if (!value) return this.tui.requestRender()
      if (value === current) return this.notify("unchanged")
      const apply = field === "status" ? this.deps.setStatus(a.address, value) : this.deps.setPriority(a.address, value)
      void apply.then(async (r) => {
        if ("error" in r) return this.notify(r.error)
        await this.loadArtifacts(v, `task:${a.address}`)
        this.notify(`${a.name}: ${current} -> ${value}`)
      })
    })
    const wrapped: Component = {
      render: (w) => picker.render(w),
      invalidate: () => picker.invalidate(),
      handleInput: (data) => {
        picker.handleInput(data)
        this.tui.requestRender()
      },
    }
    handle = this.tui.showOverlay(wrapped, { anchor: "center", width: fieldPickerWidth(field, a.name) })
    this.tui.requestRender()
  }

  private settings(): Setting[] {
    const v = this.view
    const k = v.kind
    const out: Setting[] = []
    const toggle = (label: string, group: Setting["group"], values: [string, string], on: boolean, set: (on: boolean) => void) =>
      out.push({ label, group, values, current: on ? 1 : 0, apply: (i) => set(i === 1) })

    if (v.kind === "sessions") {
      const subsets: SessionSubset[] = ["recent", "labeled"]
      out.push({
        label: "list", group: "filter", values: subsets, current: subsets.indexOf(v.subset),
        apply: (i) => {
          v.subset = subsets[i]!
          v.selected = 0
          this.previewScroll = this.previewStart()
          void this.loadSessions(v)
        },
      })
    }
    if (k !== "artifacts") {
      out.push({
        label: "recency", group: "filter", values: RECENCY_STEPS.map((d) => recencyLabel(d)), current: this.recencyStep,
        apply: (i) => {
          this.recencyStep = i
          this.deps.saveRecencyDays(this.recencyDays)
          v.selected = 0
        },
      })
    }
    if (k === "contexts" || k === "sessions") {
      const scopes = this.scopes()
      out.push({
        label: "scope", group: "filter", values: scopes, current: scopes.indexOf(this.scope),
        apply: (i) => {
          this.scope = scopes[i]!
        },
      })
    }
    if (v.kind === "contexts") {
      toggle("archived", "filter", ["hidden", "shown"], this.showArchived, (on) => {
        this.showArchived = on
        void this.loadContexts(v, this.selectedContext()?.address)
      })
      toggle("layout", "display", ["tree", "flat"], this.contextsFlat, (on) => {
        this.contextsFlat = on
        v.selected = 0
      })
    }
    if (v.kind === "sessions") {
      toggle("layout", "display", ["tree", "flat"], this.sessionsFlat, (on) => {
        this.sessionsFlat = on
        v.selected = 0
      })
    }
    if (v.kind === "artifacts") {
      toggle("layout", "display", ["tree", "recent"], v.layout === "recent", (on) => {
        if ((v.layout === "recent") !== on) this.toggleArtifactLayout(v)
      })
    }
    if (k !== "contexts" && k !== "artifacts") {
      toggle("preview", "display", ["off", "on"], this.showPreview, (on) => { this.showPreview = on })
      toggle("split", "display", ["side", "stacked"], this.stacked.has(k), (on) => {
        if (on) this.stacked.add(k)
        else this.stacked.delete(k)
      })
    }
    return out
  }

  private showSettings(): void {
    const settings = this.settings()
    const title = `settings: ${this.view.kind}`
    let handle: OverlayHandle | undefined
    const form = new SettingsForm(this.theme, this.kb, title, settings, (applied) => {
      handle?.hide()
      if (applied) this.reloadIfScopeChanged()
      this.refresh()
    })
    const wrapped: Component = {
      render: (w) => form.render(w),
      invalidate: () => form.invalidate(),
      handleInput: (data) => {
        form.handleInput(data)
        this.tui.requestRender()
      },
    }
    handle = this.tui.showOverlay(wrapped, { anchor: "center", width: settingsWidth(settings, title) })
    this.tui.requestRender()
  }

  private showActions(): void {
    const bindings = this.bindings()
    const slug = this.view.kind === "contexts" ? this.selectedContext()?.slug : undefined
    const title = `actions: ${slug ?? this.view.kind}`
    let handle: OverlayHandle | undefined
    const menu = new ActionMenu(this.theme, this.kb, title, bindings, (b) => {
      handle?.hide()
      this.tui.requestRender()
      b?.run?.()
    })
    const wrapped: Component = {
      render: (w) => menu.render(w),
      invalidate: () => menu.invalidate(),
      handleInput: (data) => {
        menu.handleInput(data)
        this.tui.requestRender()
      },
    }
    handle = this.tui.showOverlay(wrapped, { anchor: "center", width: actionMenuWidth(bindings, title) })
    this.tui.requestRender()
  }

  private showHelp(): void {
    const bindings = this.bindings()
    const title = `keys: ${this.view.kind}`
    const rows = () => this.tui.terminal.rows
    let handle: OverlayHandle | undefined
    const help = new KeyHelp(this.theme, title, bindings, () => {
      handle?.hide()
      this.tui.requestRender()
    }, () => rows() - 2)
    handle = this.tui.showOverlay(help, {
      anchor: "center",
      width: helpWidth(bindings, this.tui.terminal.columns),
      maxHeight: Math.max(5, rows() - 2),
    })
    this.tui.requestRender()
  }

  handleInput(data: string): void {
    this.dispatch(data)
    this.updateCursor()
  }

  /**
   * While the filter is editing in a modal view the terminal's own cursor
   * is shown as a thin bar (DECSCUSR 6); pi's drawn block cursor is
   * replaced by it. Outside that, pi's setting and the terminal's default
   * shape are restored.
   */
  private updateCursor(): void {
    const want = this.filter.modal && this.filter.mode === "insert" && !this.wizard
    if (want === this.barCursor) return
    this.barCursor = want
    if (want) this.hardwareCursorBefore = this.tui.getShowHardwareCursor?.() ?? false
    this.tui.setShowHardwareCursor?.(want ? true : this.hardwareCursorBefore)
    this.tui.terminal.write?.(want ? "\x1b[6 q" : "\x1b[2 q")
  }

  private restoreCursor(): void {
    this.filter.mode = "normal"
    this.updateCursor()
  }

  private dispatch(data: string): void {
    if (this.busy) return
    if (this.wizard) return this.wizardInput(this.wizard, data)
    if (this.confirmDelete) return this.confirmInput(this.confirmDelete, data)
    if (this.confirmLink) return this.confirmLinkInput(this.confirmLink.address, data)
    if (this.describing) return this.describeInput(this.describing, data)
    if (this.creating) return this.creatingInput(this.creating, data)
    const v = this.view
    this.syncModal()
    const filter = this.filter
    const toFilter = filter.modal && filter.mode === "insert" && (matchesKey(data, "escape") || matchesKey(data, "enter"))
    if (!toFilter) {
      const hit = findBinding(this.bindings(), data, filter.modal ? filter.mode : undefined)
      if (hit) return hit.run!()
    }
    if (v.kind === "artifacts") return

    const before = filter.value
    const result = filter.handleInput(data)
    if (result === "mode") return this.tui.requestRender()
    if (result === "submit") {
      v.selected = 0
      this.previewScroll = this.previewStart()
      return this.refresh()
    }
    if (result === "changed") {
      const after = filter.value
      // Emptying the query keeps the last match selected in the tree.
      const keep = before.trim() !== "" && after.trim() === "" && v.kind === "contexts"
        ? this.selectedContext()?.address
        : undefined
      v.query = after
      v.selected = 0
      if (keep && v.kind === "contexts") this.selectContext(v, keep)
      this.previewScroll = this.previewStart()
      this.refresh()
    }
  }

  private onToggleProjects(v: ContextsView): void {
    const keep = this.selectedContext()?.address
    this.projectsOnly = !this.projectsOnly
    v.selected = 0
    if (keep) this.selectContext(v, keep)
    this.refresh()
  }

  /** Reread the view's rows from cue (and previews), keeping the selection. */
  private reload(): void {
    const v = this.view
    this.notify("reloaded")
    if (v.kind === "contexts") return void this.loadContexts(v, this.selectedContext()?.address)
    if (v.kind === "sessions") {
      this.sessionsCache = undefined
      return void this.loadSessions(v)
    }
    if (v.kind === "log") return void this.loadLog(v)
    return void this.loadArtifacts(v)
  }

  /** Reload the shown contexts or sessions when the scope changed since. */
  private reloadIfScopeChanged(): void {
    const v = this.view
    if ((v.kind !== "contexts" && v.kind !== "sessions") || v.scope === this.scope) return
    if (v.kind === "contexts") return void this.loadContexts(v, this.selectedContext()?.address)
    this.sessionsCache = undefined
    v.selected = 0
    void this.loadSessions(v)
  }

  private back(): void {
    if (this.views.length > 1) {
      this.views.pop()
      this.filter.mode = "normal"
      this.input.setValue(this.view.query)
      this.status = ""
      this.reloadIfScopeChanged()
      this.refresh()
      return
    }
    this.done()
  }

  private scrollPreview(delta: number): void {
    this.previewScroll = Math.max(0, this.previewScroll + delta)
    this.tui.requestRender()
  }

  /** Jump the preview to a position (MAX_SAFE_INTEGER = bottom). */
  private scrollTo(pos: number): void {
    this.previewScroll = pos
    this.tui.requestRender()
  }

  private async onOpen(path = this.selectedPath(), target: Target): Promise<void> {
    if (!path) return
    if (target === "tmux") return this.onTmux(path)
    this.busy = true
    this.restoreCursor()
    try {
      await this.deps.editFile(path)
    } finally {
      this.busy = false
    }
    const v = this.view
    if (v.kind === "artifacts") await this.loadArtifacts(v)
    else this.refresh()
  }

  private onTmux(path: string): void {
    const err = this.deps.openInTmux(path)
    this.notify(err ?? `opened ${path.split("/").slice(-2).join("/")} in tmux`)
  }

  private async onCopy(what: "address" | "path"): Promise<void> {
    const text = what === "address"
      ? this.selectedAddress()
      : this.selectedSessionRow()?.kind === "session"
        ? this.selectedSession()?.path
        : this.selectedPath()
    if (text) await this.copyText(text)
  }

  /** Log view: the entry's address, or a markdown link titled by it. */
  private async onCopyLog(what: "address" | "link"): Promise<void> {
    const v = this.view
    const e = this.selectedLog()
    if (!e || v.kind !== "log") return
    const ctx = v.context.address
    await this.copyText(what === "address" ? entryAddress(e, ctx) : entryLink(e, ctx))
  }

  private async copyText(text: string): Promise<void> {
    try {
      await this.deps.copy(text)
      this.notify(`copied ${text}`)
    } catch (e) {
      this.notify(`copy failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  private onNewSession(target: Target): void {
    const c = this.actionContext()
    if (!c) return
    const a = this.view.kind === "artifacts" ? this.selectedArtifact() : undefined
    const task = a?.type === "task" ? this.selectedAddress() : undefined
    const err = this.deps.newSession(c.address, target, task)
    if (err) return this.notify(err)
    if (target === "here") return this.done()
    this.notify(`started a session for ${c.slug} in tmux`)
  }

  // ---- creation wizard -------------------------------------------------

  private startWizard(): void {
    const context = this.actionContext()
    if (!context) return
    const input = new Input()
    input.focused = true
    this.wizard = { context, step: "type", typeIndex: 0, asPath: false, input, error: "" }
    this.status = ""
    this.tui.requestRender()
  }

  private wizardInput(w: Wizard, data: string): void {
    if (matchesKey(data, "escape")) {
      if (w.step === "name") w.step = "type"
      else this.wizard = undefined
      return this.tui.requestRender()
    }
    if (w.step === "type") {
      const n = CREATE_TYPES.length
      if (this.kb.matches(data, "tui.select.up")) w.typeIndex = (w.typeIndex + n - 1) % n
      else if (this.kb.matches(data, "tui.select.down")) w.typeIndex = (w.typeIndex + 1) % n
      else if (matchesKey(data, "enter")) w.step = "name"
      return this.tui.requestRender()
    }
    if (matchesKey(data, "tab")) w.asPath = !w.asPath
    else if (matchesKey(data, "enter")) return void this.wizardCreate(w)
    else w.input.handleInput(data)
    w.error = ""
    this.tui.requestRender()
  }

  private async wizardCreate(w: Wizard): Promise<void> {
    const filename = artifactFilename(w.input.getValue(), w.asPath, CREATE_TYPES[w.typeIndex] !== "tmp")
    if (!filename) {
      w.error = "enter a name"
      return this.tui.requestRender()
    }
    const type = CREATE_TYPES[w.typeIndex]!
    this.busy = true
    const res = await this.deps.create(w.context.address, type, filename)
    this.busy = false
    if ("error" in res) {
      w.error = res.error
      return this.tui.requestRender()
    }
    this.wizard = undefined
    this.notify(`created ${type}/${filename}`)
    const v = this.view
    if (v.kind === "artifacts" && v.context.address === w.context.address) void this.loadArtifacts(v)
    await this.onOpen(res.path, "tmux")
  }

  private async onTogglePin(v: ContextsView): Promise<void> {
    const c = this.selectedContext()
    if (!c) return
    this.busy = true
    const err = await this.deps.setPinned(c.address, !c.pinned)
    this.busy = false
    if (err) return this.notify(err)
    this.notify(`${c.pinned ? "unpinned" : "pinned"} ${c.slug}`)
    await this.loadContexts(v, c.address)
  }

  private async onToggleArchive(v: ContextsView): Promise<void> {
    const c = this.selectedContext()
    if (!c) return
    const archive = c.archivedAt === null
    const index = v.selected
    this.busy = true
    const err = await this.deps.setArchived(c.address, archive)
    this.busy = false
    if (err) return this.notify(err)
    this.notify(`${archive ? "archived" : "unarchived"} ${c.slug}`)
    if (archive && !this.showArchived) {
      // The row is gone: leave the cursor where it was, on the next row.
      await this.loadContexts(v, "")
      v.selected = index
      return this.refresh()
    }
    await this.loadContexts(v, c.address)
  }

  /**
   * Show the highlighted context in the tree — clear the
   * query, leave flat, unfold its ancestors (structural, from the
   * pre-order rows) and select it. The recency window and unrelated
   * folds stay; zv-style, the unfolds persist.
   */
  private onReveal(v: ContextsView): void {
    const c = this.selectedContext()
    if (!c) return
    if (!this.contextsFlat && v.query.trim() === "") return this.notify("already in tree")
    const tree = this.treeRows(v)
    for (const a of ancestorsOf(tree, c.address)) this.collapsed.delete(a)
    this.contextsFlat = false
    v.query = ""
    this.input.setValue("")
    this.previewScroll = this.previewStart()
    this.growSlugWidth(v.rows)
    if (this.selectContext(v, c.address)) this.notify(`revealed ${c.slug} in tree`)
    else {
      this.selectHere(v)
      this.notify(`${c.slug} is outside the recency window`)
    }
    this.refresh()
  }

  private onToggleCollapse(v: ContextsView): void {
    const c = this.selectedContext()
    if (!c || v.query.trim() !== "") return
    if (this.collapsed.has(c.address)) this.collapsed.delete(c.address)
    else this.collapsed.add(c.address)
    this.growSlugWidth(v.rows)
    this.selectContext(v, c.address)
    this.refresh()
  }

  /** zM/zR: collapse every root with children, or expand all. */
  private onCollapseAll(v: ContextsView): void {
    if (v.query.trim() !== "") return
    const tree = this.treeRows(v)
    const roots: string[] = []
    for (let i = 0; i < tree.length; i++) {
      if (tree[i]!.depth !== 0) continue
      if (i + 1 < tree.length && tree[i + 1]!.depth > 0) roots.push(tree[i]!.address)
    }
    // zM when any collapsible root is open, zR when they are all folded
    // (deeper folds clear with the roots: zR opens everything).
    if (roots.some((a) => !this.collapsed.has(a))) {
      for (const a of roots) this.collapsed.add(a)
      this.growSlugWidth(v.rows)
      // The cursor's row may hide inside a root: move to its nearest
      // visible ancestor, scanning back through the pre-order tree.
      const keep = this.selectedContext()?.address
      if (!(keep && this.selectContext(v, keep))) {
        const idx = tree.findIndex((r) => r.address === keep)
        const depth = idx >= 0 ? tree[idx]!.depth : 0
        let j = idx
        while (j > 0 && tree[j]!.depth >= depth) j--
        const up = tree[j]?.address
        if (!(up && this.selectContext(v, up))) this.selectHere(v)
      }
    } else {
      this.collapsed.clear()
      this.growSlugWidth(v.rows)
      const keep = this.selectedContext()?.address
      if (!(keep && this.selectContext(v, keep))) this.selectHere(v)
    }
    this.refresh()
  }

  /** Resume the context's most recent session. */
  private async onResumeContext(target: Target): Promise<void> {
    const c = this.selectedContext()
    if (!c) return
    const sessions = await this.sessionsLoad()
    const newest = sessions
      .filter((s) => s.address === c.address)
      .reduce<SessionRow | undefined>((a, s) => (a && a.modified >= s.modified ? a : s), undefined)
    if (!newest) return this.notify(`no sessions in ${c.slug}; n for a new one`)
    this.onResume(newest, target)
  }

  private onResume(s = this.selectedSession(), target: Target): void {
    if (!s) return
    if (s.path === this.deps.currentSession()) return this.notify("already in this session")
    const err = this.deps.resume(s, target)
    if (err) return this.notify(err)
    if (target === "here") return this.done()
    this.notify(`resumed ${s.description.slice(0, 40)} in tmux`)
  }

  /** Fold or unfold the sessions of the row's context. */
  private onFoldSessions(v: SessionsView): void {
    const r = this.selectedSessionRow()
    if (!r || v.query.trim() !== "" || v.subset === "labeled" || this.sessionsFlat || !this.sessionFolds) return
    const address = r.context.address
    if (this.sessionFolds.has(address)) this.sessionFolds.delete(address)
    else this.sessionFolds.add(address)
    const i = this.shownSessions(v).findIndex((x) => x.kind === "context" && x.context.address === address)
    if (i >= 0) v.selected = i
    this.refresh()
  }

  /** zM/zR for sessions: fold every context with sessions, or unfold all. */
  private onFoldSessionsAll(v: SessionsView): void {
    if (v.query.trim() !== "" || v.subset === "labeled" || this.sessionsFlat || !this.sessionFolds) return
    const headers = this.shownSessions(v)
      .filter((r): r is Extract<SessionListRow, { kind: "context" }> => r.kind === "context" && r.sessions.length > 0)
    if (headers.some((r) => !this.sessionFolds!.has(r.context.address))) {
      const keep = this.selectedSessionRow()
      for (const r of headers) this.sessionFolds.add(r.context.address)
      // Session rows hid under their header: snap to the same context.
      const address = keep?.context.address
      const i = this.shownSessions(v).findIndex((r) => r.kind === "context" && r.context.address === address)
      if (i >= 0) v.selected = i
    } else {
      this.sessionFolds.clear()
    }
    this.refresh()
  }

  private onDelete(): void {
    const r = this.selectedSessionRow()
    if (r?.kind !== "session") return this.notify("select a session row to delete")
    if (r.session.path === this.deps.currentSession()) return this.notify("cannot delete the active session")
    this.confirmDelete = r.session
    this.tui.requestRender()
  }

  private onClearLabel(): void {
    const r = this.selectedSessionRow()
    if (r?.kind !== "session") return this.notify("select a session row to unlabel")
    const s = r.session
    if (s.label === undefined) return this.notify("session has no label")
    if (s.path === this.deps.currentSession()) return this.notify("cannot unlabel the active session")
    try {
      this.deps.clearLabels(s.path)
    } catch (e) {
      return this.notify(`unlabel failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    // Rows are shared between the cache and views, so this updates both.
    s.label = undefined
    const v = this.view
    if (v.kind === "sessions" && v.selected >= this.shownSessions(v).length) {
      v.selected = Math.max(0, v.selected - 1)
    }
    this.notify("label cleared")
    this.refresh()
  }

  private startCreateContext(): void {
    const c = this.selectedContext()
    if (!c) return this.notify("select a parent context")
    const input = new Input()
    input.focused = true
    this.creating = { parent: { address: c.address, slug: c.slug }, input }
    this.status = ""
    this.tui.requestRender()
  }

  private creatingInput(d: { parent: ContextRef; input: Input }, data: string): void {
    if (matchesKey(data, "escape")) {
      this.creating = undefined
      this.status = ""
    } else if (matchesKey(data, "enter")) {
      this.creating = undefined
      const slug = d.input.getValue().trim()
      if (slug) void this.createContext(d.parent, slug)
    } else {
      d.input.handleInput(data)
    }
    this.tui.requestRender()
  }

  private async createContext(parent: ContextRef, slug: string): Promise<void> {
    let err: string | undefined
    try {
      err = await this.deps.createContext(parent.address, slug)
    } catch (e) {
      err = e instanceof Error ? e.message : String(e)
    }
    if (err) return this.notify(`create failed: ${err}`)
    const v = this.view
    const address = `${parent.address}/${slug}`
    this.notify(`created context ${slug}`)
    if (v.kind === "contexts") void this.loadContexts(v, address)
    else this.refresh()
  }

  private onDescribe(): void {
    const r = this.selectedSessionRow()
    if (r?.kind !== "session") return this.notify("select a session row to describe")
    const input = new Input()
    input.focused = true
    input.setValue(r.session.description)
    this.describing = { session: r.session, input }
    this.tui.requestRender()
  }

  private describeInput(d: { session: SessionRow; input: Input }, data: string): void {
    if (matchesKey(data, "escape")) {
      this.describing = undefined
      this.status = ""
    } else if (matchesKey(data, "enter")) {
      this.describing = undefined
      const text = d.input.getValue().trim()
      if (text && text !== d.session.description) void this.describeSession(d.session, text)
    } else {
      d.input.handleInput(data)
    }
    this.tui.requestRender()
  }

  private async describeSession(s: SessionRow, text: string): Promise<void> {
    try {
      await this.deps.describeSession(s.path, text)
    } catch (e) {
      return this.notify(`describe failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    // Rows are shared between the cache and views, so this updates both.
    s.description = text
    this.notify("description set")
    this.refresh()
  }

  private confirmInput(s: SessionRow, data: string): void {
    if (matchesKey(data, "enter") || data === "y" || data === "Y") {
      this.confirmDelete = undefined
      void this.deleteSession(s)
    } else if (matchesKey(data, "escape") || data === "n" || data === "N") {
      this.confirmDelete = undefined
      this.status = ""
    }
    this.tui.requestRender()
  }

  private async deleteSession(s: SessionRow): Promise<void> {
    try {
      const how = await this.deps.deleteSession(s.path)
      const remaining = (await this.sessionsCache ?? []).filter((x) => x.path !== s.path)
      this.sessionsCache = Promise.resolve(remaining)
      for (const v of this.views) {
        if (v.kind === "sessions") v.sessions = v.sessions.filter((x) => x.path !== s.path)
      }
      this.notify(`session ${how}`)
    } catch (e) {
      this.notify(`delete failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    this.refresh()
  }

  private async onLink(): Promise<void> {
    const c = this.actionContext()
    if (!c) return
    const reason = this.deps.linkBlocker(c.address)
    if (reason) {
      this.confirmLink = { address: c.address, reason }
      this.tui.requestRender()
      return
    }
    await this.deps.link(c.address)
    this.done()
  }

  private async onSetTask(): Promise<void> {
    const a = this.selectedArtifact()
    if (!a || a.type !== "task") {
      this.notify("the selected artifact is not a task")
      return
    }
    const address = this.selectedAddress()
    if (!address) return
    const err = await this.deps.setTask(address)
    if (err) {
      this.notify(`set task failed: ${err}`)
      return
    }
    this.done()
  }

  private confirmLinkInput(address: string, data: string): void {
    if (matchesKey(data, "enter") || data === "y" || data === "Y") {
      this.confirmLink = undefined
      void this.deps.link(address).then(() => this.done())
    } else if (matchesKey(data, "escape") || data === "n" || data === "N") {
      this.confirmLink = undefined
      this.status = ""
    }
    this.tui.requestRender()
  }

  // ---- rendering -------------------------------------------------------

  private height(): number {
    return Math.max(8, this.tui.terminal.rows)
  }

  /** Rows available to the list and preview. */
  private bodyHeight(): number {
    return this.height() - 5
  }

  private filterLine(width: number): string {
    this.syncModal()
    const marker = this.filter.marker()
    if (!marker) return this.input.render(width)[0] ?? ""
    const tag = this.theme.fg(this.filter.mode === "insert" ? "accent" : "dim", marker)
    const room = Math.max(1, width - marker.length - 1)
    const line = truncateToWidth(this.input.render(room)[0] ?? "", room, "")
    return line + " ".repeat(Math.max(0, room - visibleWidth(line))) + " " + tag
  }

  invalidate(): void {
    this.previewCache = undefined
    this.input.invalidate()
  }

  render(width: number): string[] {
    const t = this.theme
    const v = this.view
    const height = this.height()
    const body = this.bodyHeight()

    const rule = t.fg("border", "─".repeat(width))
    const lines = [this.headerLine(width), this.helpLine(width)]

    if (this.wizard) {
      lines.push(rule, ...this.wizardLines(this.wizard, width, body + 1))
    } else {
      if (v.kind === "artifacts") {
        lines.push(rule)
        lines.push(...this.bodyLines(v, width, body + 1))
      } else {
        lines.push(this.filterLine(width), rule)
        lines.push(...this.bodyLines(v, width, body))
      }
    }
    while (lines.length < height - 1) lines.push("")
    const confirm = this.confirmDelete
      ? t.fg("error", `delete session "${this.confirmDelete.description}"? y/enter confirm, n/esc cancel`)
      : this.confirmLink
        ? t.fg("warning", `${this.confirmLink.reason}: clear it and link? y/enter confirm, n/esc cancel`)
        : ""
    const prompt = this.describing
      ? t.fg("accent", "description: ") + (this.describing.input.render(Math.max(1, width - 13))[0] ?? "").replace(/^> /, "")
      : this.creating
        ? t.fg("accent", `context under ${this.creating.parent.slug}: `) +
          (this.creating.input.render(Math.max(1, width - this.creating.parent.slug.length - 11))[0] ?? "").replace(/^> /, "")
        : ""
    lines.push(confirm || prompt || (this.status ? t.fg("warning", this.status) : ""))
    return lines.slice(0, height).map((l) => truncateToWidth(l, width))
  }

  private bodyLines(v: View, width: number, body: number): string[] {
    const t = this.theme
    const listFor = (w: number, h: number) => v.kind === "contexts"
      ? this.contextLines(v, w, h)
      : v.kind === "sessions"
        ? this.sessionLines(v, w, h)
        : v.kind === "log"
          ? this.logLines(v, w, h)
          : this.artifactLines(v, w, h)
    const out: string[] = []
    if (!this.previewShown()) {
      const list = listFor(width, body)
      for (let i = 0; i < body; i++) out.push(pad(list[i] ?? "", width))
    } else if (this.stacked.has(this.view.kind)) {
      const listH = Math.max(3, Math.floor((body - 1) * 0.4))
      const previewH = body - listH - 1
      const list = listFor(width, listH)
      for (let i = 0; i < listH; i++) out.push(pad(list[i] ?? "", width))
      out.push(t.fg("border", "─".repeat(width)))
      out.push(...this.previewLines(width, previewH))
    } else {
      const listWidth = Math.max(40, Math.min(width - 30, Math.floor(width * 0.55)))
      const previewWidth = Math.max(10, width - listWidth - 3)
      const list = listFor(listWidth, body)
      const preview = this.previewLines(previewWidth, body)
      const sep = t.fg("border", " │ ")
      for (let i = 0; i < body; i++) {
        out.push(pad(list[i] ?? "", listWidth) + sep + clip(preview[i] ?? "", previewWidth))
      }
    }
    return out
  }

  private wizardLines(w: Wizard, width: number, height: number): string[] {
    const t = this.theme
    const out = [t.fg("accent", t.bold(`New artifact in ${w.context.address}`)), ""]
    if (w.step === "type") {
      out.push(t.fg("muted", "type:"))
      CREATE_TYPES.forEach((type, i) => {
        const line = pad(`  ${type}`, width)
        out.push(i === w.typeIndex ? t.bg("selectedBg", line) : line)
      })
    } else {
      const type = CREATE_TYPES[w.typeIndex]!
      out.push(t.fg("muted", `type: ${type}`))
      out.push(t.fg("muted", w.asPath ? "path (nesting allowed):" : "slug:"))
      out.push(w.input.render(width)[0] ?? "")
      const name = artifactFilename(w.input.getValue(), w.asPath, type !== "tmp")
      if (name) out.push(t.fg("dim", `  -> ${type}/${name}`))
      if (w.error) out.push(t.fg("error", w.error))
    }
    return out.slice(0, height)
  }

  /** Scopes on offer, default first: project and root only when set. */
  private scopes(): BrowserScope[] {
    const out: BrowserScope[] = []
    if (this.deps.project()) out.push("project")
    if (this.deps.root()) out.push("root")
    out.push("store")
    return out
  }

  private scopeTag(): string {
    const k = this.view.kind
    if (this.scope === "store" || (k !== "contexts" && k !== "sessions")) return ""
    const tag = this.scope === "root" ? `root:${this.deps.root()}` : `project:${this.deps.project()}`
    return this.theme.fg("warning", ` ${tag}`)
  }

  private headerLine(width: number): string {
    const t = this.theme
    const v = this.view
    const here = this.deps.sessionAddress()
    const title = v.kind === "contexts"
      ? `Cue contexts ${t.fg("muted", `(${recencyLabel(this.recencyDays)})`)}${t.fg("muted", this.contextsFlat ? " flat" : " tree")}${this.showArchived ? t.fg("muted", " +archived") : ""}${this.projectsOnly ? t.fg("muted", " projects") : ""}`
      : v.kind === "sessions"
        ? `Cue sessions ${t.fg("muted", `(${v.subset === "recent" ? recencyLabel(this.recencyDays) : v.subset}) ${!this.sessionsFlat && v.subset !== "labeled" ? "tree" : "flat"}${v.context ? ` ${v.context.address}` : ""}`)}${this.sessionsProgressTag(v)}`
        : v.kind === "log"
          ? `Cue log ${t.fg("muted", `${recencyLabel(this.recencyDays)} ${v.context.address}`)}`
          : `Cue artifacts ${t.fg("muted", `${v.layout === "tree" ? "task tree" : "recent"} ${v.context.address}`)}`
    const right = t.fg("dim", `session: ${here ?? "none"}`)
    const left = t.fg("accent", t.bold(title)) + this.scopeTag()
    const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right))
    return left + " ".repeat(gap) + right
  }

  private sessionsProgressTag(v: SessionsView): string {
    if (!v.loading) return ""
    const p = this.sessionsPartial
    return this.theme.fg("accent", ` loading ${p ? `${p.loaded}/${p.total}` : "…"}`)
  }

  private helpLine(width: number): string {
    if (this.wizard) {
      const hints = this.wizard.step === "type"
        ? ["up/down type", "enter next", "esc cancel"]
        : ["enter create", "tab slug/path", "esc back"]
      return truncateToWidth(this.theme.fg("dim", hints.join(" • ")), width, "…")
    }
    return truncateToWidth(this.theme.fg("dim", "? keys"), width, "…")
  }


  /** Window of `count` rows keeping `selected` visible. */
  private window(total: number, selected: number, count: number): [number, number] {
    return centeredWindow(total, selected, count)
  }

  private contextLines(v: ContextsView, width: number, height: number): string[] {
    const t = this.theme
    if (v.loading && v.rows.length === 0) return [t.fg("dim", "loading…")]
    const rows = this.shownContexts(v)
    if (rows.length === 0) {
      if (this.projectsOnly) return [t.fg("warning", "no projects in this scope (p: show all)")]
      return [t.fg("warning", this.recencyDays !== ALL_TIME_DAYS ? `no contexts active in ${this.recencyDays}d (ctrl+up: widen)` : "no contexts")]
    }
    v.selected = Math.min(v.selected, rows.length - 1)
    const tree = !this.contextsFlat && v.query.trim() === ""
    const here = this.deps.sessionAddress()
    const mixed = new Set(rows.map((r) => r.scope)).size > 1
    const hidden = tree ? collapseTree(this.treeRows(v), this.collapsed).hidden : new Map<string, number>()
    const slugWidth = this.slugWidth
    const now = Math.floor(Date.now() / 1000)
    const tasks = this.taskCounts
    const [a, b] = this.window(rows.length, v.selected, height)
    const out: string[] = []
    for (let i = a; i < b; i++) {
      const r = rows[i]!
      const sel = i === v.selected
      const line = contextLine(t, r, { tree, here, mixed, hidden, slugWidth, now, width, tasks })
      out.push(sel ? t.bg("selectedBg", line) : line)
    }
    return out
  }

  private sessionLines(v: SessionsView, width: number, height: number): string[] {
    const t = this.theme
    if (v.loading && v.sessions.length === 0) return [t.fg("dim", "loading…")]
    const rows = this.shownSessions(v)
    if (rows.length === 0 && v.loading) return [t.fg("dim", "loading…")]
    if (rows.length === 0) return [t.fg("warning", v.subset === "labeled" ? "no labeled sessions (tab: window)" : "no sessions (ctrl+up: widen, tab: labeled)")]
    v.selected = Math.min(v.selected, rows.length - 1)
    const now = Math.floor(Date.now() / 1000)
    const here = this.deps.sessionAddress()
    const current = this.deps.currentSession()
    const flat = v.subset === "labeled" || this.sessionsFlat || v.query.trim() !== ""
    const right = (s: SessionRow | undefined) => {
      if (!s) return t.fg("muted", " ".repeat(11))
      const shown = fmtTokens(s.tokens)
      let tok = s.tokens == null ? t.fg("muted", shown) : saturationText(t, s.level ?? "nominal", shown)
      tok = " ".repeat(Math.max(0, 6 - visibleWidth(shown))) + tok
      return tok + " " + t.fg("muted", relativeAge(s.modified, now).padStart(4))
    }
    const label = (s: SessionRow) => (s.label ? " " + t.fg("error", `[${truncateToWidth(s.label, 12, "…")}]`) : "")
    const hereCwd = this.deps.currentCwd()
    const cwdTag = (s: SessionRow) => {
      const m = cwdMark(s, hereCwd)
      return m ? " " + t.fg("dim", m) : ""
    }
    const nameWidth = Math.max(10, width - 12)
    const widths = columnWidths(rows.flatMap((r) => (r.kind === "session" ? [r] : [])), nameWidth)
    const [a, b] = this.window(rows.length, v.selected, height)
    const out: string[] = []
    for (let i = a; i < b; i++) {
      const r = rows[i]!
      const sel = i === v.selected
      let name: string
      let tail: SessionRow | undefined
      if (r.kind === "context") {
        const c = r.context
        const pin = c.pinned ? t.fg("warning", "*") : " "
        const slug = c.address === here ? t.fg("accent", c.slug) : c.slug
        const folded = this.sessionFolds?.has(c.address) && r.sessions.length > 0
        const count = r.sessions.length ? t.fg("dim", ` (${r.sessions.length})${folded ? " +" : ""}`) : ""
        name = `${pin} ${"  ".repeat(c.depth)}${r.sessions.length ? slug : t.fg("dim", c.slug)}${count}`
        tail = r.sessions[0]
      } else {
        const s = r.session
        const task = taskText(s.task)
        const lead = s.path === current ? t.fg("accent", task) : s.task ? task : t.fg("dim", task)
        name = flat
          ? "  " + sessionColumns(t, r.context, widths, s, s.path === current)
          : "    " + lead + t.fg("dim", ` | ${s.description}`) + label(s) + cwdTag(s)
        tail = s
      }
      const line = cutRow(`${cutRow(name, nameWidth)} ${right(tail)}`, width)
      out.push(sel ? t.bg("selectedBg", line) : line)
    }
    return out
  }

  private artifactLines(v: ArtifactsView, width: number, height: number): string[] {
    const t = this.theme
    if (v.loading && v.rows.length === 0) return [t.fg("dim", "loading…")]
    const rows = this.shownArtifacts(v)
    if (rows.length === 0) return [t.fg("warning", "no artifacts")]
    v.selected = Math.min(v.selected, rows.length - 1)
    const now = Math.floor(Date.now() / 1000)
    const active = this.deps.activeTask?.()
    const [a, b] = this.window(rows.length, v.selected, height)
    const out: string[] = []
    for (let i = a; i < b; i++) {
      const r = rows[i]!
      const sel = i === v.selected
      const indent = "  ".repeat(r.depth)
      const room = Math.max(10, width - visibleWidth(indent))
      const fold = (folded: boolean) => t.fg("dim", folded ? "▸ " : "▾ ")
      let line: string
      if (r.kind === "section") {
        const color = r.status ? (STATUS_COLORS[r.status] ?? "muted") as Parameters<Theme["fg"]>[0] : "accent"
        line = `${fold(r.folded)}${t.fg(color, t.bold(r.label))} ${t.fg("dim", String(r.count))}`
      } else if (r.kind === "group") {
        line = `${indent}${fold(r.folded)}${t.fg(TYPE_COLOR[r.label] ?? "muted", r.label)} ${t.fg("dim", String(r.count))}`
      } else if (r.kind === "task") {
        const mark = r.count > 0 ? fold(r.folded) : "  "
        const strong = sel || r.task.address === active
        const tag = r.ownStatus && r.task.status === "in-progress"
          ? " " + t.fg((STATUS_COLORS[r.task.status] ?? "muted") as Parameters<Theme["fg"]>[0], `(${r.task.status})`)
          : ""
        const type = t.fg(TYPE_COLOR.task ?? "muted", "task".padEnd(7))
        line = indent + mark + type + taskLine(t, r.task, room - 9, { strong, active: r.task.address === active, status: false, tag, style: finishedStyle(t, r.task.status) })
      } else {
        line = indent + this.artifactRowText(r.artifact, room, r.kind === "item" && r.viaRef, r.kind === "recent" ? now : undefined)
      }
      line = pad(line, width)
      out.push(sel ? t.bg("selectedBg", line) : line)
    }
    return out
  }

  /** One non-task artifact: type, name and ref mark, with status (or age) right-aligned. */
  private artifactRowText(a: StoreArtifact, width: number, viaRef: boolean, now?: number): string {
    const t = this.theme
    const status = a.type === "task" && now !== undefined && typeof a.frontmatter.status === "string" ? a.frontmatter.status : ""
    const age = now !== undefined ? t.fg("muted", relativeAge(createdAt(a), now).padStart(4)) : ""
    const right = [status ? t.fg((STATUS_COLORS[status] ?? "muted") as Parameters<Theme["fg"]>[0], status) : "", age]
      .filter(Boolean).join(" ")
    const type = t.fg(TYPE_COLOR[a.type] ?? "muted", a.type.padEnd(7))
    const ref = viaRef ? t.fg("dim", " ↗") : ""
    const left = `${now === undefined ? "  " : ""}${type}${a.name}`
    const cut = truncateToWidth(left, Math.max(1, width - visibleWidth(right) - visibleWidth(ref) - 1), "…")
    return cut + ref + " ".repeat(Math.max(1, width - visibleWidth(cut) - visibleWidth(ref) - visibleWidth(right))) + right
  }

  private logLines(v: LogView, width: number, height: number): string[] {
    const t = this.theme
    if (v.loading && v.rows.length === 0) return [t.fg("dim", "loading…")]
    const rows = this.shownLog(v)
    if (rows.length === 0) {
      return [t.fg("warning", this.recencyDays !== ALL_TIME_DAYS ? `no log entries in ${this.recencyDays}d (ctrl+up: widen)` : "no log entries")]
    }
    v.selected = Math.min(v.selected, rows.length - 1)
    const now = Date.now()
    const [a, b] = this.window(rows.length, v.selected, height)
    const out: string[] = []
    for (let i = a; i < b; i++) {
      const e = rows[i]!
      const when = fmtStamp(e.timestamp, now)
      const trace = e.trace ? t.fg("warning", "◆") : " "
      const line = pad(`${when} ${trace} ${e.title}`, width)
      out.push(i === v.selected ? t.bg("selectedBg", line) : line)
    }
    return out
  }

  /** Log preview markdown: the entry, then its linked trace. */
  private logPreviewFor(e: LogEntry): string {
    const p = tracePath(e, this.deps.storeRoot())
    if (!p) return logPreview(e)
    try {
      return logPreview(e, readFileSync(p, "utf8"))
    } catch {
      return logPreview(e, null)
    }
  }

  /** Markdown for the preview: an artifact file or a session transcript. */
  private previewSource(path: string): string {
    let text: string
    try {
      text = readFileSync(path, "utf8")
    } catch {
      return `_cannot read ${path}_`
    }
    if (this.view.kind === "sessions") {
      // The description shows in the list row; no heading in the preview.
      return transcript(text) || "_no messages_"
    }
    return path.endsWith(".md") ? previewMarkdown(text) : "```\n" + text + "\n```"
  }

  private previewLines(width: number, height: number): string[] {
    const v = this.view
    if (v.kind === "log") {
      const e = this.selectedLog()
      if (!e) return []
      const key = `log:${e.id}`
      if (this.previewCache?.key !== key) {
        this.previewCache = { key, lines: this.renderPreview(this.logPreviewFor(e)) }
      }
      return this.sliceAndClamp(this.previewCache.lines, width, height)
    }
    const path = v.kind === "sessions" ? this.selectedSession()?.path : this.selectedPath()
    if (!path) return []
    if (this.previewCache?.key !== path) {
      this.previewCache = { key: path, lines: this.renderPreview(this.previewSource(path)) }
    }
    return this.sliceAndClamp(this.previewCache.lines, width, height)
  }

  /**
   * Markdown lines for the preview, unwrapped: rendered at a width no line
   * reaches, then cut to the pane by sliceAndClamp.
   */
  private renderPreview(md: string): string[] {
    const t = this.theme
    // Transcript role lines (`**you**` / `**agent**`) get their own colours.
    return new Markdown(md, 0, 0, getMarkdownTheme()).render(UNWRAPPED_WIDTH).map((l) => {
      // eslint-disable-next-line no-control-regex
      const plain = l.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()
      if (plain === "you") return t.bold(t.fg("accent", "you"))
      if (plain === "agent") return t.bold(t.fg("success", "agent"))
      return l
    })
  }

  private sliceAndClamp(lines: string[], width: number, height: number): string[] {
    const max = Math.max(0, lines.length - height)
    this.previewScroll = Math.min(this.previewScroll, max)
    return lines
      .slice(this.previewScroll, this.previewScroll + height)
      .map((l) => clip(l, width))
  }
}

function finishedStyle(t: Theme, status: string): ((slug: string) => string) | undefined {
  if (status === "complete") return (slug) => t.fg("dim", slug)
  if (status === "closed") return (slug) => t.fg("dim", t.strikethrough(slug))
  return undefined
}
