import { buildPacketFromDiff } from "./gen.js";
import { run } from "./git.js";
import type { Packet } from "./packet.js";

export interface Commit {
  sha: string;
  subject: string;
  author: string;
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
  const out = run(repo, ["log", "--no-color", "--format=%H%x00%ct%x00%an%x00%s", `${base}..${head}`]);
  const unpushed = pr ? new Set<string>() : unpushedShas(repo, head);
  return lines(out).map((l) => {
    const [sha = "", time = "0", author = "", ...rest] = l.split("\0");
    return { sha, subject: rest.join("\0"), author, time: Number(time), unpushed: unpushed.has(sha) };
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

/** Clock time for a commit made today, its date otherwise; always 10 columns wide. */
export function commitDate(time: number, now: number = Date.now()): string {
  const d = new Date(time * 1000);
  const today = new Date(now);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const sameDay =
    d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`.padEnd(10);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
