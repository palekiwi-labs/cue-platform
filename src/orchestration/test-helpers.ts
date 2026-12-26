import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Consumer } from "@nats-io/jetstream"
import type { Orchestration } from "./infra"
import { TURN_STREAM, turnSubject } from "./schema"

export function turnConsumer(orch: Pick<Orchestration, "js">, role: string, threadId: string): Promise<Consumer> {
  return orch.js.consumers.get(TURN_STREAM, { filter_subjects: [turnSubject(role, threadId)] })
}

export function makeWorktree(branch = "work"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "thread-wt-")))
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" })
  git("init", "-q", "-b", branch)
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
  return dir
}

let taskSeq = 0

export function uniqueTask(name = "t"): string {
  return `org/repo/ctx/task/${name}-${Date.now()}-${taskSeq++}.md`
}
