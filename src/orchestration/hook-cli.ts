import { existsSync, readFileSync } from "node:fs"
import { evidenceFromEnv, endTurn, hookDerive } from "./hook"
import { natsSettings, openOrchestration } from "./infra"
import { parseReport } from "./outcome"

async function main(argv: string[]): Promise<number> {
  const [threadId, runId, reportPath] = argv
  if (!threadId || !runId || !reportPath) {
    console.error("usage: hook-cli <thread-id> <run-id> <report-path>")
    return 2
  }
  const evidence = evidenceFromEnv(process.env)
  const report = parseReport(existsSync(reportPath) ? readFileSync(reportPath, "utf8") : null)
  const orch = await openOrchestration(natsSettings(process.env), `cue-thread-hook-${runId}`)
  try {
    const event = await endTurn(orch.kv, orch.js, threadId, runId, hookDerive(evidence, report), evidence)
    console.error(JSON.stringify({ hook: "ended", threadId, runId, outcome: event?.outcome ?? "already-ended" }))
    return 0
  } finally {
    await orch.close()
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(JSON.stringify({ hook: "failed", error: (error as Error).message }))
    process.exit(1)
  },
)
