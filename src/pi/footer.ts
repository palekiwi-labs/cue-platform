// Custom footer. Ported from pi v1.1.0's built-in FooterComponent
// (modes/interactive/components/footer.ts) with two changes:
// - context shown as absolute tokens (same figure as cue-context-usage),
//   coloured by the cue context-usage thresholds;
// - up-arrow shows total input (input + cacheRead + cacheWrite).
// The plan-usage status is right-aligned on its own line; other statuses
// render left-aligned as in pi.
import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { scopeOf, scopeOfRemote } from "./browser/sessions";
import { currentContext } from "./lib/current-context";
import { currentWorkdir } from "./lib/session-workdir";
import { buildReport, type Thresholds } from "./lib/context-usage";
import { saturationText } from "./lib/saturation-color";
import type { HasSession } from "./lib/session-thresholds";
import { activeStyle, DEFAULT_STYLE } from "./response-style";
import { speechActive } from "./speech/footer";
import { SPEECH_STATUS_KEY } from "./speech/settings";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const RIGHT_STATUS_KEY = "plan-usage";
// Session context and active task, shown right after the context tokens.
const SESSION_KEY = "cue-session";

function sanitizeStatusText(text: string): string {
  return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
  return `${Math.round(count / 1000000)}M`;
}

/** `<org>/<repo>` of a cwd's git origin; cached per cwd. */
const cwdScopes = new Map<string, string | undefined>();
function cwdScope(cwd: string): string | undefined {
  if (!cwdScopes.has(cwd)) {
    let scope: string | undefined;
    if (existsSync(cwd)) {
      const r = spawnSync("git", ["-C", cwd, "remote", "get-url", "origin"], { encoding: "utf8" });
      if (r.status === 0) scope = scopeOfRemote(r.stdout);
    }
    cwdScopes.set(cwd, scope);
  }
  return cwdScopes.get(cwd);
}

const BRANCH_TTL_MS = 5000;

export type BranchLookup = (dir: string) => Promise<string | undefined>;

const gitBranch: BranchLookup = (dir) =>
  new Promise((done) => {
    execFile("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }, (err, out) =>
      done(err ? undefined : out.trim() || undefined),
    );
  });

/**
 * Git branch of one directory at a time, looked up in the background.
 * `get` answers from the cache and starts a refresh when the directory
 * changed or the entry is older than the TTL; `onUpdate` fires when a
 * refresh changes the answer.
 */
export function workdirBranchCache(
  onUpdate: () => void,
  lookup: BranchLookup = gitBranch,
  now: () => number = Date.now,
) {
  let entry: { dir: string; at: number; branch: string | undefined } | undefined;
  let pending: string | undefined;
  return {
    get(dir: string): string | undefined {
      const fresh = entry?.dir === dir && now() - entry.at < BRANCH_TTL_MS;
      if (!fresh && pending !== dir) {
        pending = dir;
        lookup(dir).then((branch) => {
          if (pending === dir) pending = undefined;
          const changed = entry?.dir !== dir || entry.branch !== branch;
          entry = { dir, at: now(), branch };
          if (changed) onUpdate();
        });
      }
      return entry?.dir === dir ? entry.branch : undefined;
    },
  };
}

function formatCwd(cwd: string, home: string | undefined): string {
  if (!home) return cwd;
  const rel = relative(resolve(home), resolve(cwd));
  const inside =
    rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
  if (!inside) return cwd;
  return rel === "" ? "~" : `~${sep}${rel}`;
}

type Totals = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
};

function addUsage(t: Totals, u: any): void {
  if (!u) return;
  t.input += u.input ?? 0;
  t.output += u.output ?? 0;
  t.cacheRead += u.cacheRead ?? 0;
  t.cacheWrite += u.cacheWrite ?? 0;
  t.cost += u.cost?.total ?? 0;
}

function sessionTotals(ctx: ExtensionContext) {
  const totals: Totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  let cacheHit: number | undefined;
  for (const entry of ctx.sessionManager.getEntries() as any[]) {
    if (entry.type === "usage") {
      addUsage(totals, entry.usage);
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const u = entry.message.usage;
      addUsage(totals, u);
      const prompt = u.input + u.cacheRead + u.cacheWrite;
      cacheHit = prompt > 0 ? (u.cacheRead / prompt) * 100 : undefined;
    } else if (
      entry.type === "message" &&
      entry.message.role === "toolResult" &&
      entry.message.usage
    ) {
      addUsage(totals, entry.message.usage);
    } else if (
      (entry.type === "branch_summary" || entry.type === "compaction") &&
      entry.usage
    ) {
      addUsage(totals, entry.usage);
    }
  }
  return { totals, cacheHit };
}

// Compact rendering for known status keys; others are dimmed like the
// rest of the footer. The publisher's text stays verbose so pi's
// built-in footer remains readable without this extension.
function styleStatus(_key: string, text: string, theme: any): string {
  return theme.fg("dim", text);
}

// Left text, right text right-aligned; right is truncated first.
function joinLR(left: string, right: string, width: number): string {
  let l = truncateToWidth(left, width, "...");
  const lw = visibleWidth(l);
  if (!right) return l;
  const avail = width - lw - 2;
  if (avail <= 0) return l;
  const r = truncateToWidth(right, avail, "");
  return l + " ".repeat(Math.max(0, width - lw - visibleWidth(r))) + r;
}

/** Custom two-line footer; context tokens are coloured by the session thresholds. */
export function registerFooter(pi: ExtensionAPI, thresholds: (ctx: HasSession) => Thresholds): void {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI) return;
    ctx.ui.setFooter((tui, theme, footerData) => {
      const unsub = footerData.onBranchChange(() => tui.requestRender());
      const workdirBranches = workdirBranchCache(() => tui.requestRender());
      return {
        dispose: unsub,
        invalidate() {},
        render(width: number): string[] {
          const { totals } = sessionTotals(ctx);
          const usage = ctx.getContextUsage();
          const model = ctx.model;
          const dim = (s: string) => theme.fg("dim", s);

          // Line 1: workdir (branch)    ...    (provider) model • level
          const anchor = ctx.sessionManager.getCwd();
          const cwd = currentWorkdir(ctx);
          let pwd = formatCwd(cwd, process.env.HOME);
          const branch = cwd === anchor ? footerData.getGitBranch() : workdirBranches.get(cwd);
          if (branch) pwd = `${pwd} (${branch})`;

          const modelName = model?.id || "no-model";
          let modelText = modelName;
          if ((model as any)?.reasoning) {
            const lvl = pi.getThinkingLevel() || "off";
            modelText = lvl === "off" ? `${modelName} • thinking off` : `${modelName} • ${lvl}`;
          }
          const style = activeStyle();
          if (style !== DEFAULT_STYLE) modelText = `${modelText} • ${style}`;
          const withProvider =
            footerData.getAvailableProviderCount() > 1 && model
              ? `(${model.provider}) ${modelText}`
              : modelText;
          const statuses = footerData.getExtensionStatuses();
          // Red when the cwd's repo is not the linked context's scope: the
          // session was created in another repo than its context's.
          const address = currentContext(ctx.sessionManager.getBranch());
          const repo = address ? cwdScope(cwd) : undefined;
          const drifted = repo !== undefined && repo !== scopeOf(address!);
          const speaking = speechActive(statuses.get(SPEECH_STATUS_KEY));
          const left1 = drifted ? theme.fg("error", pwd) : dim(pwd);
          const right1 = dim(withProvider);
          const line1 =
            visibleWidth(left1) + 2 + visibleWidth(right1) <= width
              ? joinLR(left1, right1, width)
              : joinLR(left1, dim(modelText), width);

          // Line 2: tokens cost context statuses    ...    plan-usage
          const totalIn = totals.input + totals.cacheRead + totals.cacheWrite;
          const tokenParts: string[] = [];
          if (totalIn) tokenParts.push(`↑${formatTokens(totalIn)}`);
          if (totals.output) tokenParts.push(`↓${formatTokens(totals.output)}`);
          const sub = model ? ctx.modelRegistry.isUsingOAuth(model) : false;
          const cost =
            totals.cost || sub ? `$${totals.cost.toFixed(3)}${sub ? " (sub)" : ""}` : "";

          const tokens = usage?.tokens;
          let ctxStr: string;
          if (tokens == null) {
            ctxStr = dim("?");
          } else {
            const level = buildReport(tokens, thresholds(ctx)).level;
            ctxStr = saturationText(theme, level, formatTokens(tokens));
          }

          const others = Array.from(statuses.entries())
            .filter(
              ([k]) =>
                k !== RIGHT_STATUS_KEY && k !== SPEECH_STATUS_KEY && k !== SESSION_KEY,
            )
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, t]) => styleStatus(k, sanitizeStatusText(t), theme));
          const right = statuses.get(RIGHT_STATUS_KEY) ?? "";

          const build = (withCost: boolean) =>
            [
              tokenParts.length ? dim(tokenParts.join(" ")) : "",
              withCost && cost ? dim(cost) : "",
              ctxStr,
              statuses.has(SESSION_KEY)
                ? speaking
                  ? theme.fg("warning", sanitizeStatusText(statuses.get(SESSION_KEY)!))
                  : sanitizeStatusText(statuses.get(SESSION_KEY)!)
                : "",
              ...others,
            ]
              .filter(Boolean)
              .join(" ");
          // Drop cost first when narrow; it says little on a subscription.
          let left = build(true);
          if (right && visibleWidth(left) + 2 + visibleWidth(right) > width) {
            left = build(false);
          }
          return [line1, joinLR(left, right, width)];
        },
      };
    });
  });
}
