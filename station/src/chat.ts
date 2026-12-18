import { homedir } from "node:os";
import { join } from "node:path";
import { spawnAsync } from "./git.js";

export const CHAT_OPTION = "@station-chat";

const slugPart = (s: string): string => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");

export function chatSessionId(repoSlug: string, pr: number): string {
  return `station-${slugPart(repoSlug)}-pr-${pr}`;
}

export function worktreeSessionId(repoSlug: string, branch: string): string {
  return `station-${slugPart(repoSlug)}-branch-${slugPart(branch)}`;
}

export function chatSessionDir(env: NodeJS.ProcessEnv = process.env): string {
  const agentDir = env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  return join(agentDir, "station-sessions");
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

export function piCommand(sessionId: string, sessionDir: string, context: string | null): string {
  const args = ["pi", "--session-dir", shellQuote(sessionDir), "--session-id", shellQuote(sessionId)];
  if (context !== null) args.push("--cue-inject", shellQuote(context));
  return args.join(" ");
}

export function chatWindowArgs(name: string, cwd: string, command: string): string[] {
  return ["new-window", "-P", "-F", "#{window_id}", "-n", name, "-c", cwd, `direnv exec ${shellQuote(cwd)} ${command}`];
}

export function findChatWindow(listing: string, sessionId: string): string | null {
  for (const line of listing.split("\n")) {
    const [id, tag] = line.trim().split(" ");
    if (id && tag === sessionId) return id;
  }
  return null;
}

export type Tmux = (args: string[]) => Promise<string>;

const tmux: Tmux = (args) => spawnAsync("tmux", args, process.cwd());

export interface ChatTarget {
  sessionId: string;
  window: string;
  cwd: string;
  context: string | null;
}

export function prChatTarget(repoSlug: string, pr: number, cwd: string, context: string): ChatTarget {
  return { sessionId: chatSessionId(repoSlug, pr), window: `pr-${pr}`, cwd, context };
}

/** Switch to the target's chat window, or open one running pi on its session. */
export async function openChat(target: ChatTarget, run: Tmux = tmux, env: NodeJS.ProcessEnv = process.env): Promise<"switched" | "launched"> {
  if (!env.TMUX) throw new Error("station chat needs tmux");
  const id = target.sessionId;
  const listing = await run(["list-windows", "-a", "-F", `#{window_id} #{${CHAT_OPTION}}`]);
  const existing = findChatWindow(listing, id);
  if (existing !== null) {
    await run(["switch-client", "-t", existing]);
    return "switched";
  }
  const command = piCommand(id, chatSessionDir(env), target.context);
  const window = (await run(chatWindowArgs(target.window, target.cwd, command))).trim();
  await run(["set-option", "-w", "-t", window, CHAT_OPTION, id]);
  return "launched";
}
