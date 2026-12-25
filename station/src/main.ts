import { spawnSync } from "node:child_process";
import {
  type Component,
  KeybindingsManager,
  matchesKey,
  type OverlayHandle,
  ProcessTerminal,
  setKeybindings,
  TUI_KEYBINDINGS,
  TuiAltScreen,
} from "@earendil-works/pi-tui";
import { ChangesView, type ComposeRequest } from "./changes.js";
import { run, spawnAsync } from "./git.js";
import { FindingsView, headInRepo, loadRun, loadSources } from "./findings.js";
import { createNatsClient } from "../../src/nats/client.js";
import { chooseFindingStatus } from "./finding-status.js";
import { checkoutPr } from "./checkout.js";
import { LAUNCHES, type LaunchKind, launchPickerText, launchReview, launchWalkthrough } from "./launch.js";
import { ReviewStatuses } from "./pr-status.js";
import { PR_SORTS, PrsView, sortPickerText } from "./prs.js";
import { pruneReviews } from "./prune.js";
import { PrsSource } from "./prs-source.js";
import { LivePrs, sourceFeed } from "./prs-live.js";
import { GithubClient } from "../../github-service/src/client.js";
import { backdrop, ComposeBox, Popup, type PopupContent, popupWidth } from "./popup.js";
import type { PacketFile } from "./packet.js";
import { preparerRun, submitToSupervisor } from "./prepare.js";
import { walkthroughSaveCommand } from "./walkthrough-save.js";
import { fromDemo, fromPr, fromRange, highlights, resolvePr, type PrSummary, prRepo, repoSlug, type Review } from "./source.js";
import { commitPacket, listCommits } from "./commits.js";
import { buildRound, ensureContext, osc52, reviewContext, type RoundComment, submitRound } from "./round.js";
import { openChat, prChatTarget, worktreeSessionId } from "./chat.js";
import {
  loadComments,
  loadFolds,
  loadWalkthroughComments,
  moveReviewState,
  saveComments,
  saveFolds,
  saveWalkthroughComments,
} from "./state.js";
import { currentWalkthrough, findingsTab, type PrTabHost, walkthroughTab } from "./pr-tabs.js";
import { WalkthroughDrafts } from "./walkthrough-comments.js";
import { githubTab } from "./feedback-view.js";
import { Drafts } from "./drafts.js";
import { linkContext, prContext, reviewSources } from "./pr-review.js";
import { TabsScreen } from "./tabs.js";
import { ActivityView } from "./activity-view.js";
import { type ActivityFeed, followActivity } from "./activity-source.js";
import { repoLabel } from "./activity.js";
import { loadWalkthrough, loadWalkthroughSources, WalkthroughView } from "./walkthrough.js";
import { detectProject, type Project, projectRepos } from "./project.js";
import { listWorktrees, openTmuxWindow, pullWorktree } from "./worktrees-source.js";
import { sortByLastCommit, type WorktreeRow, WorktreesView, worktreeCommits, worktreeRows } from "./worktrees.js";

let contextOverride: string | null = null;

function usage(code: number): never {
  const out = code === 0 ? console.log : console.error;
  out("usage: station                  open pull requests (in a GitHub repo), else branch changes");
  out("       station prs              open pull requests of this repository");
  out("       station branch           changes on the current branch vs its base (branch.<name>.base, else origin/HEAD, origin/main, origin/master, local default)");
  out("       station pr <number>      changes of a GitHub pull request");
  out("       station <base>..<head>   changes in a commit range");
  out("       station clean            remove review worktrees of closed PRs");
  out("       station findings <run>   verified findings of a review run (<ctx address>/review/runs/<run_id>)");
  out("       station walkthrough <w>  guided walkthrough (<ctx address>/review/walkthrough/<id>.json)");
  out("       station demo             built-in demo diff");
  out("       station prepare-walkthrough <number> [--head <sha>] [--model <alias>]");
  out("                                submit a walkthrough preparer run for a PR to the supervisor");
  out("       station walkthrough-save --repo <path> --pr <n> --base <sha> --head <sha> <file>");
  out("                                validate a walkthrough file and save it to review-pr-N");
  out("");
  out("  --activity         open the git activity view instead of the home screen");
  out("  --all-repos        with --activity, show git activity of all repositories");
  out("  --project <addr>   project mode: worktrees of every repository in the cue project (default: tmux session name when it is a project)");
  out("  --context <slug>   cue context for submitted comment rounds of non-PR reviews (default review-<branch-slug>; PR reviews always use review-pr-N)");
  process.exit(code);
}

function currentHead(repoPath: string): string | null {
  try {
    return run(repoPath, ["rev-parse", "HEAD"]).trim();
  } catch {
    return null;
  }
}

function openEditor(
  tui: TuiAltScreen,
  repoPath: string,
  file: PacketFile,
  line: number,
  base?: string,
): void {
  openPath(tui, repoPath, file.status === "deleted" ? (file.old_path ?? file.path) : file.path, line, base);
}

function openPath(tui: TuiAltScreen, repoPath: string, path: string, line: number, base?: string): void {
  const editor = process.env.EDITOR ?? "nvim";
  const env = { ...process.env };
  if (base !== undefined && base !== "" && headInRepo(repoPath, base)) env.STATION_BASE = base;
  else delete env.STATION_BASE;
  tui.stop({ preserveScreen: true });
  spawnSync(editor, [`+${line}`, path], { cwd: repoPath, stdio: "inherit", env });
  tui.start();
  tui.requestRender(true);
}

function changesView(
  router: Router,
  review: Review,
  onQuit: () => void,
  quitLabel?: string,
  drafts = reviewDrafts(router, review),
  onRefreshed?: () => void,
  onChat?: () => void,
): ChangesView {
  const refresh = review.refresh === undefined
    ? undefined
    : refresher(router, review, () => view, onRefreshed);
  const view: ChangesView = new ChangesView({
    title: review.title,
    subtitle: review.subtitle,
    packet: review.packet,
    highlights: review.highlights,
    folds: loadFolds(review.key),
    comments: loadComments(review.key),
    headMatches: currentHead(review.repoPath) === review.packet.head_sha,
    onQuit,
    quitLabel,
    onFolds: (folds) => saveFolds(review.key, folds),
    onCopy: (text) => process.stdout.write(osc52(text)),
    repoPath: review.repoPath,
    onComments: (comments) => saveComments(review.key, comments),
    onCompose: (request, done) => router.compose(request, done),
    onOpen: (file, line) => openEditor(router.tui, review.repoPath, file, line, review.packet.base_sha),
    drafts,
    onRefresh: refresh,
    onChat,
    commits: () => listCommits(review.repoPath, review.packet.base_sha, review.packet.head_sha, review.pr !== null),
    onCommit: (sha) => {
      const packet = commitPacket(review.repoPath, sha);
      return { packet, highlights: highlights(review.repoPath, packet) };
    },
  });
  return view;
}

function refresher(router: Router, review: Review, view: () => ChangesView, onRefreshed?: () => void): () => void {
  let busy = false;
  return () => {
    const load = review.refresh;
    if (busy || load === undefined) return;
    busy = true;
    view().setNotice("refreshing…");
    router.tui.requestRender(true);
    void new Promise((resolve) => setImmediate(resolve))
      .then(load)
      .then((next) => {
        const previous = review.key;
        Object.assign(review, next);
        const state = moveReviewState(previous, review.key);
        view().update({
          title: review.title,
          subtitle: review.subtitle,
          packet: review.packet,
          highlights: review.highlights,
          headMatches: currentHead(review.repoPath) === review.packet.head_sha,
          comments: state.comments,
          folds: state.folds,
        });
        onRefreshed?.();
      })
      .catch((e) => view().setNotice(`refresh failed: ${errText(e)}`, true))
      .finally(() => {
        busy = false;
        router.tui.requestRender();
      });
  };
}

function reviewDrafts(router: Router, review: Review): Drafts {
  return new Drafts((comments, done) => void submit(router, review, comments, done));
}

async function submit(router: Router, review: Review, comments: RoundComment[], done: (ok: boolean) => void): Promise<void> {
  const title = "submit comments";
  const fail = (text: string): void => router.showPopup({ title, text, error: true, footer: "any key" }, true);
  if (review.cueDir === null) {
    fail("this review has no repository to submit to");
    return;
  }
  let context: string;
  try {
    context = reviewContext(review.branch, review.pr, contextOverride);
  } catch (e) {
    fail(errText(e));
    return;
  }
  router.showPopup({ title, text: `writing ${comments.length} comment${comments.length === 1 ? "" : "s"} to ${context}…` });
  const target = { repo: review.repo, key: review.key, title: review.title, branch: review.branch, pr: review.pr };
  const round = buildRound(target, review.packet.base_sha, review.packet.head_sha, comments, Math.floor(Date.now() / 1000));
  try {
    const address = await submitRound(review.cueDir, context, round);
    done(true);
    router.showPopup(
      { title: "round submitted", text: address, footer: "y copy  any key close" },
      true,
      { y: () => process.stdout.write(osc52(address)) },
    );
  } catch (e) {
    done(false);
    fail(errText(e));
  }
}

interface Screen extends Component {
  handleInput(data: string): void;
  handleEscape?(): boolean;
}

class Router {
  readonly publisher = createNatsClient({ name: "review station" });
  readonly tui = new TuiAltScreen(new ProcessTerminal());
  private screen: Screen | null = null;
  private popup: { handles: OverlayHandle[]; dismissable: boolean; keys: Record<string, () => void> } | null = null;
  private composing: { box: ComposeBox; handle: OverlayHandle; done: (text: string | null) => void } | null = null;

  constructor() {
    this.publisher.start();
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => this.quit());
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, {
      "tui.altScreen.pageUp": [],
      "tui.altScreen.pageDown": [],
      "tui.altScreen.previousPrompt": [],
      "tui.altScreen.nextPrompt": [],
    }));
    this.tui.addInputListener((data) => {
      if (this.composing !== null) {
        if (data === "\x1b") this.endCompose(null);
        else this.composing.box.editor.handleInput(matchesKey(data, "alt+enter") ? "\n" : data);
      } else if (this.popup !== null) {
        const action = this.popup.keys[data];
        if (this.popup.dismissable) {
          this.hidePopup();
          action?.();
        } else if (data === "\x03") this.quit();
      } else if (data === "\x1b") {
        this.screen?.handleEscape?.();
      } else this.screen?.handleInput(data);
      this.tui.requestRender();
      return { consume: true };
    });
    process.stdout.on("resize", () => this.tui.requestRender(true));
  }

  show(screen: Screen): void {
    if (this.screen !== null) this.tui.removeChild(this.screen);
    this.screen = screen;
    this.tui.addChild(screen);
    this.tui.requestRender(true);
  }

  showPopup(content: PopupContent, dismissable = false, keys: Record<string, () => void> = {}): void {
    this.hidePopup();
    const opts = { nonCapturing: true } as const;
    this.popup = {
      dismissable,
      keys,
      handles: [
        this.tui.showOverlay(backdrop, { ...opts, anchor: "top-left", width: "100%", maxHeight: "100%" }),
        this.tui.showOverlay(new Popup(content), { ...opts, anchor: "center", width: popupWidth() }),
      ],
    };
    this.tui.requestRender();
  }

  compose(request: ComposeRequest, done: (text: string | null) => void): void {
    const box = new ComposeBox(this.tui, request.title, request.text);
    box.editor.onSubmit = (text) => this.endCompose(text.trim() === "" ? null : text.trimEnd());
    const handle = this.tui.showOverlay(box, { nonCapturing: true, anchor: "bottom-center", width: "100%" });
    this.composing = { box, handle, done };
    this.tui.requestRender();
  }

  private endCompose(text: string | null): void {
    const c = this.composing;
    if (c === null) return;
    this.composing = null;
    c.box.release();
    c.handle.hide();
    c.done(text);
    this.tui.requestRender();
  }

  hidePopup(): void {
    for (const h of this.popup?.handles ?? []) h.hide();
    this.popup = null;
    this.tui.requestRender();
  }

  quit(): void {
    this.composing?.box.release(true);
    this.tui.stop({ preserveScreen: true });
    void this.publisher.close().finally(() => process.exit(0));
  }
}

function prTabs(
  router: Router,
  review: Review,
  chosen: Map<string, string>,
  github: GithubClient,
  onQuit: () => void,
  quitLabel?: string,
): TabsScreen {
  const pr = review.pr;
  const repo = review.cueDir;
  if (pr === null || repo === null) throw new Error("not a pull request review");
  const drafts = reviewDrafts(router, review);
  const walkthroughDrafts = new WalkthroughDrafts(
    loadWalkthroughComments(review.key),
    (state) => saveWalkthroughComments(review.key, state),
    () => currentWalkthrough(reviewSources(review.repo, pr, review.branch), pr, chosen),
    (request, done) => router.compose(request, done),
  );
  drafts.register("walkthrough", walkthroughDrafts);
  const host: PrTabHost = {
    repo,
    repoSlug: review.repo,
    pr,
    branch: review.branch,
    prHead: review.packet.head_sha,
    prWorktree: review.repoPath,
    chosen,
    github,
    onQuit,
    openPath: (cwd, path, line, base) => openPath(router.tui, cwd, path, line, base),
    showPopup: (content, dismissable, keys) => router.showPopup(content, dismissable, keys),
    onCopy: (text) => process.stdout.write(osc52(text)),
    compose: (request, done) => router.compose(request, done),
    link: (context) => linkContext(repo, pr, context),
    walkthroughDrafts,
    drafts,
    publishFindingStatus: router.publisher.publish,
    requestRender: () => router.tui.requestRender(),
  };
  return new TabsScreen([
    { label: "changes", screen: () => changesView(router, review, onQuit, quitLabel, drafts, () => (host.prHead = review.packet.head_sha)) },
    { label: "findings", screen: () => findingsTab(host) },
    { label: "walkthrough", screen: () => walkthroughTab(host) },
    { label: "github", screen: () => githubTab(host) },
  ], { p: () => void startChat(router, review, pr, repo) });
}

async function startChat(router: Router, review: Review, pr: number, repo: string): Promise<void> {
  try {
    const context = await ensureContext(repo, `review-pr-${pr}`, `Review PR #${pr}`);
    await openChat(prChatTarget(review.repo, pr, review.repoPath, context));
  } catch (e) {
    router.showPopup({ title: "chat", text: e instanceof Error ? e.message : String(e), error: true, footer: "any key" }, true);
    router.tui.requestRender();
  }
}

async function branchContextAddress(path: string, branch: string): Promise<string | null> {
  let context: string;
  try {
    context = run(path, ["config", `branch.${branch}.cue-context`]).trim();
  } catch {
    return null;
  }
  if (context === "") return null;
  const status = await spawnAsync("cue", ["status", "-C", path, "--context", context, "--json"], path);
  return (JSON.parse(status) as { address: string }).address;
}

async function startWorktreeChat(router: Router, repo: string, row: WorktreeRow): Promise<void> {
  try {
    if (row.branch === null) throw new Error("pi needs a branch; this worktree is detached");
    const context = await branchContextAddress(row.path, row.branch);
    await openChat({ sessionId: worktreeSessionId(repo, row.branch), window: row.branch, cwd: row.path, context });
  } catch (e) {
    router.showPopup({ title: "chat", text: errText(e), error: true, footer: "any key" }, true);
    router.tui.requestRender();
  }
}

function showReview(review: Review): void {
  const router = new Router();
  if (review.pr === null) {
    router.show(changesView(router, review, () => router.quit()));
  } else {
    const github = new GithubClient();
    const tabs = prTabs(router, review, new Map(), github, () => {
      tabs.dispose();
      void github.close().finally(() => router.quit());
    });
    router.show(tabs);
  }
  router.tui.start();
}

function showWalkthrough(address: string): void {
  const walkthrough = loadWalkthrough(address);
  const repoPath = process.cwd();
  if (!headInRepo(repoPath, walkthrough.head)) {
    throw new Error(`head ${walkthrough.head.slice(0, 10)} is not in this repository; run from a checkout of the reviewed repo (git fetch may help)`);
  }
  const router = new Router();
  router.show(new WalkthroughView({
    walkthrough,
    sources: loadWalkthroughSources(repoPath, walkthrough),
    subtitle: address,
    onQuit: () => router.quit(),
    onOpen: (rev, file, line) => {
      if (rev === walkthrough.head) openPath(router.tui, repoPath, file, line, walkthrough.base);
      else router.showPopup({ title: "open", text: `${file} is at ${rev.slice(0, 10)}, not the head; open it from station pr`, error: true, footer: "any key" }, true);
    },
  }));
  router.tui.start();
}

async function clean(): Promise<void> {
  const repo = prRepo(process.cwd());
  if (repo === null) throw new Error("not in a GitHub repository");
  const source = new PrsSource(repoSlug(repo).toLowerCase());
  let prs: PrSummary[];
  try {
    const data = await source.load(true);
    if (!data.healthy) throw new Error(`refusing to prune: ${data.note}`);
    prs = data.prs;
  } finally {
    await source.client.close();
  }
  const r = await pruneReviews(repo, new Set(prs.map((p) => p.number)));
  for (const n of r.removed) console.log(`removed #${n}`);
  for (const n of r.kept) console.log(`kept #${n} (uncommitted changes)`);
  if (r.removed.length + r.kept.length === 0) console.log("nothing to clean");
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface HomeOptions {
  activity: boolean;
  allRepos: boolean;
}

function commonDir(cwd: string): string {
  return run(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
}

interface ActivityTab {
  view: ActivityView;
  close: () => Promise<void>;
}

function activityTab(router: Router, cwd: string, name: string | null, allRepos: boolean, onQuit: () => void): ActivityTab {
  const repoDir = commonDir(cwd);
  const view = new ActivityView({
    repoDir,
    repoName: name ?? repoLabel({ common_dir: repoDir }),
    allRepos,
    onQuit,
    onCopy: (text) => process.stdout.write(osc52(text)),
  });
  let feed: ActivityFeed | null = null;
  let closed = false;
  const started = followActivity({
    onEvent: (e) => {
      view.add(e);
      router.tui.requestRender();
    },
    onError: (text) => {
      view.setNote(`GIT_ACTIVITY: ${text}`);
      router.tui.requestRender();
    },
  }).then((f) => {
    feed = f;
    view.setNote("");
    if (closed) void f.close();
  }).catch((e) => view.setNote(errText(e))).finally(() => router.tui.requestRender());
  return {
    view,
    close: async () => {
      closed = true;
      await started;
      await (feed as ActivityFeed | null)?.close();
    },
  };
}

function showActivity(cwd: string, allRepos: boolean): void {
  const router = new Router();
  const tab: ActivityTab = activityTab(router, cwd, null, allRepos, () => void tab.close().finally(() => router.quit()));
  router.show(tab.view);
  router.tui.start();
}

function showPrs(repo: string, project: Project | null): void {
  const router = new Router();
  let busy = false;
  const source = new PrsSource(repoSlug(repo).toLowerCase());
  const toList = (): void => router.show(tabs);
  const chosen = new Map<string, string>();
  const loadWorktrees = (): WorktreeRow[] | Promise<WorktreeRow[]> => {
    if (project === null) return worktreeRows(repo, listWorktrees(repo), repoSlug(repo));
    return projectRepos(project, { slug: repoSlug(repo), path: repo }).then((repos) =>
      sortByLastCommit(repos.flatMap((r) => worktreeRows(r.path, listWorktrees(r.path), r.slug, r.links))),
    );
  };
  const openWorktree = (row: WorktreeRow, sha?: string): void => {
    try {
      const view = changesView(router, fromRange(row.path, undefined), toList, "back", undefined, undefined,
        () => void startWorktreeChat(router, row.repoSlug, row));
      if (sha !== undefined) view.openCommit(sha);
      router.show(view);
    } catch (e) {
      router.showPopup({ title: "open", text: errText(e), error: true, footer: "any key" }, true);
    }
  };
  const open = async (pr: PrSummary): Promise<void> => {
    if (busy) return;
    busy = true;
    router.showPopup({ title: `#${pr.number}`, text: `fetching ${pr.title}…`, footer: "ctrl+c quit" });
    try {
      const review = await fromPr(repo, String(pr.number));
      router.hidePopup();
      const tabs = prTabs(router, review, chosen, source.client, () => {
        tabs.dispose();
        toList();
      }, "back");
      router.show(tabs);
    } catch (e) {
      router.showPopup({ title: `#${pr.number}`, text: errText(e), error: true, footer: "any key" }, true);
    } finally {
      busy = false;
    }
  };
  const checkout = async (pr: PrSummary): Promise<void> => {
    if (busy) return;
    busy = true;
    const title = `checkout #${pr.number}`;
    router.showPopup({ title, text: `checking out ${pr.headRef} in ${repo}…`, footer: "ctrl+c quit" });
    try {
      router.showPopup({ title, text: await checkoutPr(repo, pr.number), footer: "any key" }, true);
    } catch (e) {
      router.showPopup({ title, text: errText(e), error: true, footer: "any key" }, true);
    } finally {
      busy = false;
    }
  };
  const launch = async (pr: PrSummary, kind: LaunchKind): Promise<void> => {
    if (busy) return;
    busy = true;
    const title = `${kind} #${pr.number}`;
    router.showPopup({ title, text: `launching ${kind} for ${pr.title}…`, footer: "ctrl+c quit" });
    try {
      const station = [process.execPath, process.argv[1] ?? "station"];
      if (kind === "review") {
        const r = await launchReview(repo, pr.number);
        if (r.address !== null) {
          const address = r.address;
          router.showPopup(
            { title, text: r.text, footer: "y copy  any key close" },
            true,
            { y: () => process.stdout.write(osc52(address)) },
          );
        } else {
          router.showPopup({ title, text: r.text, footer: "any key" }, true);
        }
      } else {
        const text = await launchWalkthrough(repo, pr.number, station);
        router.showPopup({ title, text, footer: "any key" }, true);
      }
    } catch (e) {
      router.showPopup({ title, text: errText(e), error: true, footer: "any key" }, true);
    } finally {
      busy = false;
      statuses.refresh();
    }
  };
  const list = new PrsView({
    repo: repoSlug(repo),
    onQuit: () => quit(),
    onOpen: (pr) => void open(pr),
    onCheckout: (pr) =>
      router.showPopup(
        { title: `checkout #${pr.number}`, text: `check out ${pr.headRef} in ${repo}?`, footer: "y confirm · any other key cancel" },
        true,
        { y: () => void checkout(pr) },
      ),
    onLaunch: (pr) =>
      router.showPopup(
        { title: `launch #${pr.number}`, text: launchPickerText(), footer: "any other key cancel" },
        true,
        Object.fromEntries(LAUNCHES.map((l) => [l.key, () => void launch(pr, l.kind)])),
      ),
    onRefresh: () => {
      statuses.refresh();
      void live.refresh();
    },
    onCopy: (text) => process.stdout.write(osc52(text)),
    onPickSort: (current, choose) =>
      router.showPopup(
        { title: "sort", text: sortPickerText(current), footer: "any other key cancel" },
        true,
        Object.fromEntries(PR_SORTS.map((s) => [s.key, () => choose(s.sort)])),
      ),
  });
  const statuses = new ReviewStatuses(list, repoSlug(repo), () => router.tui.requestRender());
  let listed = "";
  const live = new LivePrs(list, sourceFeed(source), () => {
    const now = list.targets().map((t) => t.number).join(",");
    if (now !== listed) {
      listed = now;
      statuses.refresh();
    }
    router.tui.requestRender();
  });
  const worktrees = new WorktreesView({
    repo: repoSlug(repo),
    project: project === null ? undefined : { address: project.address, subtree: project.subtree },
    onQuit: () => quit(),
    onOpen: openWorktree,
    onRefresh: loadWorktrees,
    onCopy: (text) => process.stdout.write(osc52(text)),
    onShell: openTmuxWindow,
    onPull: (row) => pullWorktree(row.path, row.branch),
    requestRender: () => router.tui.requestRender(),
    commits: worktreeCommits,
    onOpenCommit: openWorktree,
  });
  try {
    worktrees.load(loadWorktrees());
  } catch (e) {
    worktrees.setNote(errText(e));
  }
  const quit = (): void => {
    live.dispose();
    statuses.dispose();
    void Promise.allSettled([source.client.close()]).finally(() => router.quit());
  };
  const tabs = new TabsScreen([
    { label: "worktrees", screen: () => worktrees },
    { label: "prs", screen: () => list },
  ]);
  router.show(tabs);
  router.tui.start();
  void live.start();
}

function showFindings(address: string): void {
  const findingsRun = loadRun(address);
  const repoPath = process.cwd();
  if (!headInRepo(repoPath, findingsRun.head)) {
    throw new Error(`head ${findingsRun.head.slice(0, 10)} is not in this repository; run from a checkout of the reviewed repo (git fetch may help)`);
  }
  const files = findingsRun.findings.flatMap((f) => (f.file === null ? [] : [f.file]));
  const router = new Router();
  router.show(new FindingsView({ run: findingsRun, sources: loadSources(repoPath, findingsRun.head, files),
    onQuit: () => router.quit(),
    onStatus: (finding) => chooseFindingStatus(findingsRun, finding, router.showPopup.bind(router), router.publisher.publish),
    onOpen: (file, line) => openPath(router.tui, repoPath, file, line, findingsRun.base),
  }));
  router.tui.start();
}

type Target = Review | { prs: string } | { activity: string } | { findings: string } | { walkthrough: string };

async function resolve(args: string[], home: HomeOptions): Promise<Target> {
  const [cmd, arg, extra] = args;
  if (extra !== undefined) usage(2);
  const homeFlags = home.activity || home.allRepos;
  if (cmd === undefined) {
    if (homeFlags) return { activity: process.cwd() };
    const repo = prRepo(process.cwd());
    if (repo !== null) return { prs: repo };
    return fromRange(process.cwd(), undefined);
  }
  if (homeFlags) usage(2);
  if (cmd === "branch" && arg === undefined) return fromRange(process.cwd(), undefined);
  if (cmd === "prs" && arg === undefined) {
    const repo = prRepo(process.cwd());
    if (repo === null) throw new Error("not in a GitHub repository");
    return { prs: repo };
  }
  if (cmd === "clean" && arg === undefined) {
    await clean();
    process.exit(0);
  }
  if (cmd === "demo" && arg === undefined) return fromDemo();
  if (cmd === "findings" && arg !== undefined) return { findings: arg };
  if (cmd === "walkthrough" && arg !== undefined) return { walkthrough: arg };
  if (cmd === "pr" && arg !== undefined && /^\d+$/.test(arg)) return fromPr(process.cwd(), arg);
  if (cmd.includes("..") && arg === undefined) return fromRange(process.cwd(), cmd);
  usage(2);
}

function takeFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("-")) usage(2);
  args.splice(i, 2);
  return value;
}

async function prepareWalkthrough(args: string[]): Promise<void> {
  const head = takeFlag(args, "--head");
  const model = takeFlag(args, "--model");
  const [number, extra] = args;
  if (number === undefined || extra !== undefined || !/^\d+$/.test(number)) usage(2);
  const pr = await resolvePr(process.cwd(), number, head);
  const station = [process.execPath, process.argv[1] ?? "station"];
  const { batchId, runIds } = await submitToSupervisor([preparerRun(station, pr, model)]);
  console.log(`submitted walkthrough for #${pr.number} at ${pr.headSha.slice(0, 12)}`);
  console.log(`batch ${batchId}  run ${runIds.join(" ")}`);
}

export async function main(): Promise<void> {
  process.title = "station";
  const args = process.argv.slice(2);
  if (args[0] === "walkthrough-save" || args[0] === "prepare-walkthrough") {
    try {
      if (args[0] === "walkthrough-save") process.exit(await walkthroughSaveCommand(args.slice(1)));
      await prepareWalkthrough(args.slice(1));
      process.exit(0);
    } catch (e) {
      console.error(`station: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    }
  }
  const flag = args.indexOf("--context");
  if (flag !== -1) {
    const value = args[flag + 1];
    if (value === undefined || value.startsWith("-")) usage(2);
    contextOverride = value;
    args.splice(flag, 2);
  }
  if (args[0] === "--help" || args[0] === "-h") usage(0);
  const takeSwitch = (name: string): boolean => {
    const i = args.indexOf(name);
    if (i === -1) return false;
    args.splice(i, 1);
    return true;
  };
  const home: HomeOptions = { activity: takeSwitch("--activity"), allRepos: takeSwitch("--all-repos") };
  const projectFlag = takeFlag(args, "--project");
  let target: Target;
  let project: Project | null = null;
  try {
    target = await resolve(args, home);
    if (projectFlag !== undefined && !("prs" in target)) usage(2);
    if ("prs" in target) project = detectProject(projectFlag);
    if (contextOverride !== null && ("prs" in target || ("pr" in target && target.pr !== null))) {
      throw new Error("--context is not allowed for PR reviews; rounds go to review-pr-N");
    }
    if ("findings" in target) {
      showFindings(target.findings);
      return;
    }
    if ("walkthrough" in target) {
      showWalkthrough(target.walkthrough);
      return;
    }
  } catch (e) {
    console.error(`station: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  if ("activity" in target) showActivity(target.activity, home.allRepos);
  else if ("prs" in target) showPrs(target.prs, project);
  else showReview(target);
}
