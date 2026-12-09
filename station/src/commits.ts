import { buildPacketFromDiff } from "./gen.js";
import { run } from "./git.js";
import type { Packet } from "./packet.js";

export interface Commit {
  sha: string;
  subject: string;
  time: number;
  unpushed: boolean;
}

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function lines(text: string): string[] {
  return text.split("\n").filter((l) => l !== "");
}

function unpushedShas(repo: string, head: string): Set<string> {
  try {
    run(repo, ["rev-parse", "--verify", "-q", "@{u}"]);
    return new Set(lines(run(repo, ["rev-list", `@{u}..${head}`])));
  } catch {
    return new Set(lines(run(repo, ["rev-list", head, "--not", "--remotes"])));
  }
}

/** Commits of base..head, newest first; PR snapshots have no unpushed commits. */
export function listCommits(repo: string, base: string, head: string, pr: boolean): Commit[] {
  const out = run(repo, ["log", "--no-color", "--format=%H%x00%ct%x00%s", `${base}..${head}`]);
  const unpushed = pr ? new Set<string>() : unpushedShas(repo, head);
  return lines(out).map((l) => {
    const [sha = "", time = "0", ...rest] = l.split("\0");
    return { sha, subject: rest.join("\0"), time: Number(time), unpushed: unpushed.has(sha) };
  });
}

/** The diff of one commit against its first parent, as a packet. */
export function commitPacket(repo: string, sha: string): Packet {
  let parent: string;
  try {
    parent = run(repo, ["rev-parse", "--verify", "-q", `${sha}^`]).trim();
  } catch {
    parent = EMPTY_TREE;
  }
  const diff = run(repo, ["diff", "--no-color", "--full-index", "-M50", parent, sha]);
  const branch = run(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const subject = run(repo, ["log", "-1", "--format=%s", sha]).trim();
  return buildPacketFromDiff(diff, { repoPath: repo, branch, baseSha: parent, headSha: sha, subject, now: Date.now() });
}

export function commitAge(time: number, now: number): string {
  const s = Math.max(0, Math.floor(now / 1000) - time);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 60) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 30))}mo`;
}
