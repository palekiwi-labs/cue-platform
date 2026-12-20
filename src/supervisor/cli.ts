import { reconcileLoop } from "./daemon";
import { finalize } from "./finalize";
import { serveNats } from "./nats";
import { loadRoster, RosterError } from "./roster";
import { stateRoot } from "./store";
import { submitCommand, submitNative, targetCommand, type SubmitOptions } from "./submit";

const USAGE =
  "usage: cue-supervisor submit [--detach] [--request-id <id>] [<spec.json>|-] | status run|batch <id> | cancel run|batch <id> | agents | daemon | finalize <run-dir>";

function which(name: string): string {
  const path = Bun.which(name);
  if (path === null) throw new Error(`${name} not found on PATH`);
  return path;
}

function submitOptions(args: string[]): SubmitOptions | null {
  const options: SubmitOptions = { input: "-", detach: false };
  let input: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const flag = arg.startsWith("-") && arg !== "-" ? arg : "<input>";
    if (seen.has(flag)) return null;
    seen.add(flag);
    if (arg === "--detach") options.detach = true;
    else if (arg === "--request-id" && args[i + 1]) options.requestId = args[++i];
    else if (flag === "<input>") input = arg;
    else return null;
  }
  if (input !== undefined) options.input = input;
  return options;
}

function agents(): number {
  try {
    console.log(JSON.stringify(loadRoster(), null, 2));
    return 0;
  } catch (error) {
    if (error instanceof RosterError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }
}

async function main(argv: string[]): Promise<number> {
  const [command, arg, extra, ...rest] = argv;
  if (command === "agents" && arg === undefined) return agents();
  const targetId = rest.length === 0 ? extra : undefined;
  if ((command === "status" || command === "cancel") && (arg === "run" || arg === "batch") && targetId) {
    return targetCommand(command, arg === "run" ? { kind: "run", runId: targetId } : { kind: "batch", batchId: targetId });
  }
  if (command === "daemon" && arg === undefined) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    try {
      await Promise.all([
        serveNats({
          root: stateRoot(),
          piPath: process.env.CUE_SUPERVISOR_PI ?? which("pi"),
          shPath: which("sh"),
          finalizeCommand: (runDir) => [process.execPath, import.meta.path, "finalize", runDir],
          env: process.env,
        }, controller.signal),
        reconcileLoop(stateRoot(), {
          signal: controller.signal,
          intervalMs: Number(process.env.CUE_SUPERVISOR_RECONCILE_MS ?? 5_000),
          report: (states) => console.log(JSON.stringify({ reconciliation: states })),
        }),
      ]);
    } finally {
      controller.abort();
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
    }
    return 0;
  }
  if (command === "submit" && arg === "--wait" && extra === "--spec" && argv[3] && argv.length === 4) {
    return submitCommand(argv[3]);
  }
  if (command === "submit") {
    const options = submitOptions(argv.slice(1));
    if (options) return submitNative(options);
  }
  if (command === "finalize" && arg) {
    finalize(arg);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

process.exit(await main(process.argv.slice(2)));
