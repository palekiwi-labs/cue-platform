import { existsSync, readFileSync } from "node:fs"
import { evidenceFromEnv, endTurn, hookDerive } from "./hook"
import { natsSettings, openOrchestration } from "./infra"
import { parseReport } from "./outcome"
import { collectFacts } from "./report"

/** ExecStopPost entry point of a turn unit: `<thread-id> <run-id> <report-path>`. */
export async function runHook(argv: string[]): Promise<number> {
  const [threadId, runId, reportPath] = argv
  if (!threadId || !runId || !reportPath) {
    console.error("usage: cue-thread turn-ended <thread-id> <run-id> <report-path>")
    return 2
  }
  const evidence = evidenceFromEnv(process.env)
  const report = parseReport(existsSync(reportPath) ? readFileSync(reportPath, "utf8") : null)
  const orch = await openOrchestration(natsSettings(process.env), `cue-thread-hook-${runId}`)
  try {
    const event = await endTurn(orch.kv, orch.js, threadId, runId, {
      derive: hookDerive(evidence, report),
      facts: (record) =>
        collectFacts({ cwd: record.cwd, task: record.task, startHead: record.run?.startHead, startedAt: record.run?.startedAt ?? 0 }),
      evidence,
    })
    console.error(JSON.stringify({ hook: "ended", threadId, runId, outcome: event?.outcome ?? "already-ended" }))
    return 0
  } finally {
    await orch.close()
  }
}
