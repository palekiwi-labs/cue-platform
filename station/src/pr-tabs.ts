import type { PopupContent } from "./popup.js";
import { FindingsView, headInRepo, loadRun, loadSources } from "./findings.js";
import type { ComposeRequest } from "./changes.js";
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
  onQuit: () => void;
  openPath: (cwd: string, path: string, line: number, base?: string) => void;
  showPopup: (content: PopupContent, dismissable: boolean, keys?: Record<string, () => void>) => void;
  compose: (request: ComposeRequest, done: (text: string | null) => void) => void;
  link: (context: string) => Promise<void>;
  walkthroughDrafts?: WalkthroughDrafts;
  drafts?: Drafts;
}

export type FindingsTabHost = PrTabHost;

export function sourceLabel(source: ReviewSource): string {
  return source.kind === "pr" ? "pr" : `${source.kind} ${source.context.split("/")[2] ?? source.context}`;
}

function headMark(head: string, prHead: string): string {
  return head !== "" && head === prHead ? "*" : " ";
}

export function runPickerText(runs: RunEntry[], prHead: string): string {
  return runs
    .slice(0, PICK_KEYS.length)
    .map(
      (r, i) =>
        `${PICK_KEYS[i]} ${headMark(r.head, prHead)} ${r.runId}  head ${r.head.slice(0, 10)}  ${r.verified ? "verified" : r.state}  ${sourceLabel(r.source)}`,
    )
    .join("\n");
}

export function walkthroughPickerText(entries: WalkthroughEntry[], prHead: string): string {
  return entries
    .slice(0, PICK_KEYS.length)
    .map((w, i) => `${PICK_KEYS[i]} ${headMark(w.head, prHead)} ${w.id}  head ${w.head.slice(0, 10)}  ${w.title}  ${sourceLabel(w.source)}`)
    .join("\n");
}

function hostSources(host: PrTabHost): ReviewSource[] {
  return reviewSources(host.repoSlug, host.pr, host.branch);
}

interface Producer<E extends { address: string }> {
  name: string;
  folder: string;
  list(): E[];
  pickerText(entries: E[], prHead: string): string;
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
      else if (entries.length === 1) this.load(entries[0]!.address);
      else this.pick(entries);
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
      hints: "P pick  L link context  R refresh",
    });
  }

  private pick(entries = this.producer.list()): void {
    if (entries.length === 0) {
      const searched = hostSources(this.host).map((s) => `  ${s.context}/review/${this.producer.folder}/`);
      this.inner = this.notice([`no ${this.producer.name} in`, ...searched, "", "L link a context holding one"]);
      return;
    }
    if (!this.loaded) this.inner = this.notice([`no ${this.producer.name} chosen`, "", "P pick one"]);
    const keys = Object.fromEntries(
      entries.slice(0, PICK_KEYS.length).map((e, i) => [PICK_KEYS[i]!, () => this.load(e.address)]),
    );
    const text = this.producer.pickerText(entries, this.host.prHead);
    this.host.showPopup({ title: this.producer.name, text, footer: "* at PR head · any other key cancel" }, true, keys);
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
    if (data === "R") {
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
