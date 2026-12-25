import type { GithubClient } from "../../github-service/src/client.js";
import type { PopupContent } from "./popup.js";
import { chooseFindingStatus, type PublishFindingStatus } from "./finding-status.js";
import { FindingsView, headInRepo, loadRun, loadSources } from "./findings.js";
import { BOLD, C, type ComposeRequest, RESET } from "./changes.js";
import { age } from "./prs.js";
import {
  contextOf,
  findingsWorktree,
  listRuns,
  prContext,
  type ReviewSource,
  reviewSources,
  type RunEntry,
} from "./pr-review.js";
import { NoticeView, type TabScreen } from "./tabs.js";
import {
  listWalkthroughs,
  loadWalkthrough,
  loadWalkthroughSources,
  type Walkthrough,
  type WalkthroughEntry,
  WalkthroughView,
} from "./walkthrough.js";
import type { WalkthroughDrafts } from "./walkthrough-comments.js";
import type { Drafts } from "./drafts.js";

const PICK_KEYS = "abcdefghijklmnorstuvwxyz";

export interface PrTabHost {
  repo: string;
  repoSlug: string;
  pr: number;
  branch: string | null;
  prHead: string;
  prWorktree: string;
  chosen: Map<string, string>;
  github: GithubClient;
  onQuit: () => void;
  openPath: (cwd: string, path: string, line: number, base?: string) => void;
  showPopup: (content: PopupContent, dismissable: boolean, keys?: Record<string, () => void>) => void;
  publishFindingStatus?: PublishFindingStatus;
  onCopy?: (text: string) => void;
  compose: (request: ComposeRequest, done: (text: string | null) => void) => void;
  link: (context: string) => Promise<void>;
  walkthroughDrafts?: WalkthroughDrafts;
  drafts?: Drafts;
  requestRender?: () => void;
}

export type FindingsTabHost = PrTabHost;

const SOURCE_NOTE: Record<ReviewSource["kind"], string> = {
  pr: "this PR",
  branch: "branch review",
  linked: "linked",
};

const RUN_STATE: Record<string, [string, string]> = {
  completed: ["reviewed", C.text],
  incomplete: ["incomplete", C.mod],
  failed: ["failed", C.del],
  aborted: ["interrupted", C.del],
  running: ["unfinished", C.mod],
};

/** The unix time embedded in a run id or walkthrough id, else null. */
export function idTime(id: string): number | null {
  const m = id.match(/(?:^|\D)(\d{9,11})(?:\D|$)/);
  return m === null ? null : Number(m[1]);
}

export function pickerTime(id: string, now = Date.now()): string {
  const t = idTime(id);
  if (t === null) return id;
  const d = new Date(t * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${stamp}  ${age(d.toISOString(), now).padStart(3)} ago`;
}

/** A run with something to show: verified, or finished with reviewer output. */
export function runUsable(r: RunEntry): boolean {
  return r.verified || r.state === "completed" || r.state === "incomplete";
}

function runState(r: RunEntry): string {
  const [label, color] = r.verified ? ["verified", C.add] : (RUN_STATE[r.state] ?? [r.state, C.dim]);
  return `${color}${label.padEnd(11)}`;
}

function sha(head: string, prHead: string): string {
  return `${head !== "" && head === prHead ? C.add : C.dim}${head.slice(0, 10)}`;
}

/**
 * Picker text grouped by source: a dimmed context line, then each entry
 * indented under it with its pick key, time, and `line` columns.
 */
function grouped<E extends { source: ReviewSource }>(entries: E[], line: (e: E) => string, now: number): string {
  const out: string[] = [];
  let context: string | null = null;
  entries.slice(0, PICK_KEYS.length).forEach((e, i) => {
    if (e.source.context !== context) {
      context = e.source.context;
      if (out.length > 0) out.push("");
      out.push(`${C.dim}${context.split("/")[2] ?? context}  ${C.faint}${SOURCE_NOTE[e.source.kind]}${RESET}`);
    }
    const id = "runId" in e ? String(e.runId) : "id" in e ? String(e.id) : "";
    out.push(`  ${C.accent}${BOLD}${PICK_KEYS[i]}${RESET}  ${C.text}${pickerTime(id, now)}  ${line(e)}${RESET}`);
  });
  return out.join("\n");
}

export function runPickerText(runs: RunEntry[], prHead: string, now = Date.now()): string {
  return grouped(runs, (r) => `${runState(r)}  ${sha(r.head, prHead)}`, now);
}

export function walkthroughPickerText(entries: WalkthroughEntry[], prHead: string, now = Date.now()): string {
  return grouped(entries, (w) => `${sha(w.head, prHead)}  ${C.text}${w.title}`, now);
}

function hostSources(host: PrTabHost): ReviewSource[] {
  return reviewSources(host.repoSlug, host.pr, host.branch);
}

interface Producer<E extends { address: string }> {
  name: string;
  folder: string;
  list(): E[];
  pickerText(entries: E[], prHead: string): string;
  shown?(entry: E): boolean;
  view(address: string, open: (head: string, file: string, line: number, base?: string) => void, previous?: TabScreen): TabScreen;
}

/**
 * A PR tab over one producer folder in review-pr-N: loads the single entry,
 * asks once with a lettered picker when there are several, and remembers
 * the choice per PR in the host's `chosen` map.
 */
class ProducerTab<E extends { address: string }> implements TabScreen {
  private inner: TabScreen;
  private loaded = false;
  private address: string | undefined;

  constructor(
    private readonly host: PrTabHost,
    private readonly producer: Producer<E>,
  ) {
    this.inner = this.notice([]);
    this.discover();
  }

  private discover(): void {
    try {
      const entries = this.producer.list();
      const remembered = this.host.chosen.get(this.key);
      if (remembered !== undefined && entries.some((e) => e.address === remembered)) this.load(remembered);
      else {
        const shown = this.shown(entries);
        const candidates = shown.length > 0 ? shown : entries;
        if (candidates.length === 1) this.load(candidates[0]!.address);
        else this.pick(entries);
      }
    } catch (e) {
      this.failure(e);
    }
  }

  private failure(e: unknown): void {
    const text = e instanceof Error ? e.message : String(e);
    if (!this.loaded) this.inner = this.notice([text, "", "P pick one"]);
    this.host.showPopup({ title: "reload", text, error: true, footer: "any key" }, true);
  }

  private get key(): string {
    return `${this.producer.folder}#${this.host.pr}`;
  }

  private notice(body: string[]): TabScreen {
    return new NoticeView({
      title: `${this.producer.name}  #${this.host.pr}`,
      subtitle: prContext(this.host.repoSlug, this.host.pr),
      body,
      onQuit: this.host.onQuit,
      hints: `P${C.dim} pick  ${C.text}L${C.dim} link context  ${C.text}r${C.dim} refresh${C.text}`,
    });
  }

  private shown(entries: E[]): E[] {
    const filter = this.producer.shown;
    return filter === undefined ? entries : entries.filter((e) => filter(e));
  }

  private pick(entries = this.producer.list(), all = false): void {
    if (entries.length === 0) {
      const searched = hostSources(this.host).map((s) => `  ${s.context}/review/${this.producer.folder}/`);
      this.inner = this.notice([`no ${this.producer.name} in`, ...searched, "", "L link a context holding one"]);
      return;
    }
    if (!this.loaded) this.inner = this.notice([`no ${this.producer.name} chosen`, "", "P pick one"]);
    const shown = this.shown(entries);
    const listed = all || shown.length === 0 ? entries : shown;
    const hidden = entries.length - listed.length;
    const keys: Record<string, () => void> = Object.fromEntries(
      listed.slice(0, PICK_KEYS.length).map((e, i) => [PICK_KEYS[i]!, () => this.load(e.address)]),
    );
    let toggle = "";
    if (hidden > 0) {
      keys.A = () => this.pick(entries, true);
      toggle = `A show ${hidden} hidden · `;
    } else if (all && shown.length < entries.length) {
      keys.A = () => this.pick(entries, false);
      toggle = "A hide unusable · ";
    }
    const text = this.producer.pickerText(listed, this.host.prHead);
    this.host.showPopup({ title: this.producer.name, text, footer: `${toggle}green sha = PR head · other key cancel` }, true, keys);
  }

  private load(address: string, refresh = false): void {
    if (!this.loaded) this.address = address;
    try {
      const next = this.producer.view(address, (head, file, line, base) => void this.open(head, file, line, base), refresh ? this.inner : undefined);
      this.inner = next;
      this.address = address;
      this.loaded = true;
      this.host.chosen.set(this.key, address);
    } catch (e) {
      this.failure(e);
    }
  }

  private async open(head: string, file: string, line: number, base?: string): Promise<void> {
    try {
      const cwd = head === this.host.prHead ? this.host.prWorktree : await findingsWorktree(this.host.repo, this.host.pr, head);
      this.host.openPath(cwd, file, line, base);
    } catch (e) {
      this.host.showPopup({ title: "open", text: e instanceof Error ? e.message : String(e), error: true, footer: "any key" }, true);
    }
  }

  invalidate(): void {
    this.inner.invalidate?.();
  }

  handleInput(data: string): void {
    if (data === "r" || data === "R") {
      if (this.address === undefined) this.discover();
      else this.load(this.address, true);
    } else if (data === "L") {
      this.promptLink();
    } else if (data === "P") {
      try {
        this.pick();
      } catch (e) {
        this.failure(e);
      }
    } else this.inner.handleInput(data);
  }

  private promptLink(): void {
    this.host.compose({ title: `link a context to ${prContext(this.host.repoSlug, this.host.pr)}`, text: "" }, (text) => {
      if (text === null) return;
      const context = contextOf(text.trim());
      if (context === null) {
        this.failure(new Error(`not a context address (<org>/<repo>/<context>): ${text.trim()}`));
        return;
      }
      void this.link(context);
    });
  }

  private async link(context: string): Promise<void> {
    try {
      await this.host.link(context);
    } catch (e) {
      this.failure(e);
      return;
    }
    if (this.address === undefined) this.discover();
    else this.pick();
  }

  handleEscape(): boolean {
    return this.inner.handleEscape?.() === true;
  }

  render(width: number): string[] {
    return this.inner.render(width);
  }
}

function requireHead(repo: string, head: string): void {
  if (!headInRepo(repo, head)) throw new Error(`head ${head.slice(0, 10)} is not in this repository (git fetch may help)`);
}

export function findingsTab(host: PrTabHost): TabScreen {
  return new ProducerTab<RunEntry>(host, {
    name: "review run",
    folder: "runs",
    list: () => listRuns(hostSources(host)),
    pickerText: runPickerText,
    shown: runUsable,
    view: (address, open, previous) => {
      const run = loadRun(address);
      requireHead(host.repo, run.head);
      const files = run.findings.flatMap((f) => (f.file === null ? [] : [f.file]));
      const view = new FindingsView({
        run,
        sources: loadSources(host.repo, run.head, files),
        onQuit: host.onQuit,
        onOpen: (file, line) => open(run.head, file, line, run.base),
        refreshable: true,
        onStatus: (finding) => chooseFindingStatus(run, finding, host.showPopup, host.publishFindingStatus ?? (() => false)),
      });
      if (previous instanceof FindingsView) view.restorePosition(previous);
      return view;
    },
  });
}

/** The walkthrough chosen for the PR, else the newest one, for drafts read before the tab loads it. */
export function currentWalkthrough(sources: ReviewSource[], pr: number, chosen: Map<string, string>): Walkthrough | null {
  const address = chosen.get(`walkthrough#${pr}`) ?? listWalkthroughs(sources)[0]?.address;
  if (address === undefined) return null;
  try {
    return loadWalkthrough(address);
  } catch {
    return null;
  }
}

export function walkthroughTab(host: PrTabHost): TabScreen {
  return new ProducerTab<WalkthroughEntry>(host, {
    name: "walkthrough",
    folder: "walkthrough",
    list: () => listWalkthroughs(hostSources(host)),
    pickerText: walkthroughPickerText,
    view: (address, open, previous) => {
      const walkthrough = loadWalkthrough(address);
      requireHead(host.repo, walkthrough.head);
      const sources = loadWalkthroughSources(host.repo, walkthrough);
      const view = new WalkthroughView({
        walkthrough,
        sources,
        subtitle: address.split("/").slice(0, 3).join("/"),
        onQuit: host.onQuit,
        onOpen: (rev, file, line) => open(rev, file, line, walkthrough.base),
        drafts: host.walkthroughDrafts,
        comments: host.drafts,
        refreshable: true,
      });
      if (previous instanceof WalkthroughView) view.restorePosition(previous);
      host.walkthroughDrafts?.use(walkthrough);
      return view;
    },
  });
}
