import { homedir } from "node:os";
import { join } from "node:path";
import { ThreadError } from "./registry";

export interface TaskAddress {
  address: string;
  org: string;
  repo: string;
  context: string;
  slug: string;
}

const SEGMENT = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

/** Parses `<org>/<repo>/<context>/task/<slug>.md`; throws ThreadError otherwise. */
export function parseTaskAddress(address: string): TaskAddress {
  const parts = address.split("/");
  const file = parts[4] ?? "";
  const slug = file.endsWith(".md") ? file.slice(0, -3) : "";
  const [org, repo, context] = parts;
  if (parts.length !== 5 || parts[3] !== "task" || ![org, repo, context, slug].every((s) => SEGMENT.test(s ?? ""))) {
    throw new ThreadError(`not a task address <org>/<repo>/<context>/task/<slug>.md: '${address}'`);
  }
  return { address, org, repo, context: `${org}/${repo}/${context}`, slug };
}

export function storeRoot(env: NodeJS.ProcessEnv): string {
  return env.CUE_STORE?.trim() || join(env.HOME ?? homedir(), "cue");
}
