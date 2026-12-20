import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cancel } from "./cancel";
import { reconcile } from "./reconcile";
import { launchBatch, waitForResults } from "./run";
import { parseBatchSpec } from "./spec";
import { stateRoot } from "./store";

const CLI = join(import.meta.dir, "cli.ts");

async function main([command, arg, extra]: string[]): Promise<number> {
  if (command === "launch") {
    const detach = arg === "--detach";
    const specPath = detach ? extra : arg;
    const batch = launchBatch(parseBatchSpec(JSON.parse(readFileSync(specPath, "utf8"))), {
      root: stateRoot(),
      piPath: process.env.CUE_SUPERVISOR_PI ?? Bun.which("pi")!,
      shPath: Bun.which("sh")!,
      finalizeCommand: (runDir) => [process.execPath, CLI, "finalize", runDir],
      env: process.env,
    });
    if (detach) {
      console.log(JSON.stringify({ batchId: batch.batchId, runIds: batch.runs.map((r) => r.runId) }));
      return 0;
    }
    const results = await waitForResults(batch);
    console.log(JSON.stringify({ batchId: batch.batchId, runs: results }));
    return results.every((r) => r.result.outcome === "succeeded") ? 0 : 1;
  }
  if (command === "cancel" && (arg === "run" || arg === "batch")) {
    console.log(JSON.stringify(cancel(stateRoot(), arg === "run" ? { kind: "run", runId: extra } : { kind: "batch", batchId: extra })));
    return 0;
  }
  if (command === "reconcile") {
    console.log(JSON.stringify(reconcile(stateRoot())));
    return 0;
  }
  throw new Error(`test-launcher: unknown command ${command}`);
}

process.exit(await main(process.argv.slice(2)));
