import { randomUUID } from "node:crypto";
import { connect } from "@nats-io/transport-node";
import type { ResolvedPr } from "./source.js";

export const PREPARER_AGENT = "walkthrough-preparer";

function quote(arg: string): string {
  return /^[A-Za-z0-9_\/.:=@+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

/** The exact command the preparer runs to validate and save, using this station build. */
export function saveCommand(station: string[], pr: ResolvedPr): string {
  return [
    ...station,
    "walkthrough-save",
    "--repo",
    pr.repo,
    "--pr",
    String(pr.number),
    "--base",
    pr.baseSha,
    "--head",
    pr.headSha,
    "/tmp/walkthrough-pr-" + pr.number + ".json",
  ]
    .map(quote)
    .join(" ");
}

export function preparerPrompt(station: string[], pr: ResolvedPr): string {
  return [
    `Write a walkthrough for pull request #${pr.number} of ${pr.slug}: ${pr.title}`,
    `Branch ${pr.headRefName} into ${pr.baseRefName}.`,
    `Merge-base (base): ${pr.baseSha}`,
    `Head: ${pr.headSha}`,
    "",
    "Save it with this command (change the file path if you write elsewhere):",
    "",
    `    ${saveCommand(station, pr)}`,
  ].join("\n");
}

export interface PreparerRun {
  cwd: string;
  context: string;
  prompt: string;
  agent: string;
  model?: string;
  worktree: { base: string };
}

export function preparerRun(station: string[], pr: ResolvedPr, model?: string): PreparerRun {
  return {
    cwd: pr.repo,
    context: `review-pr-${pr.number}`,
    prompt: preparerPrompt(station, pr),
    agent: PREPARER_AGENT,
    ...(model !== undefined ? { model } : {}),
    worktree: { base: pr.headSha },
  };
}

/** Submits runs to the NATS supervisor and returns the batch and run ids. */
export async function submitToSupervisor(runs: PreparerRun[]): Promise<{ batchId: string; runIds: string[] }> {
  const nc = await connect({
    servers: process.env.CUE_NATS_URL?.trim() || "nats://127.0.0.1:4222",
    name: "station",
    timeout: 2_000,
    reconnect: false,
  });
  try {
    const body = { requestId: `station-${randomUUID()}`, spec: { runs } };
    let msg;
    try {
      msg = await nc.request("agent.supervisor.v1.submit", JSON.stringify(body), { timeout: 10_000 });
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      throw new Error(/no responders/i.test(text) ? "no supervisor is running" : `supervisor submit failed: ${text}`);
    }
    const reply = msg.json() as { ok: boolean; data?: { batchId: string; runIds: string[] }; error?: { message: string } };
    if (!reply.ok || reply.data === undefined) throw new Error(`supervisor rejected the run: ${reply.error?.message ?? "unknown error"}`);
    return reply.data;
  } finally {
    await nc.close();
  }
}
