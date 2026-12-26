import { connectSupervisor } from "../supervisor/client";
import { runHook } from "../orchestration/hook-cli";
import { report, send, start, status, type StartOptions, type ThreadDeps } from "./commands";
import { ThreadError } from "./registry";

const USAGE = [
  "usage: cue-thread start <task-address> [--repo <path>] [--branch <name>] [--agent <name>] [--model <alias>] [--prompt <text>] [--wait]",
  "       cue-thread send <thread> <prompt> [--wait]",
  "       cue-thread status [<thread>] [--project <context-address>]",
  "       cue-thread report done|blocked|waiting --note <text>",
  "       cue-thread turn-ended <thread-id> <run-id> <report-path>",
].join("\n");

function spawnText(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new ThreadError(`${cmd.slice(0, 3).join(" ")} failed: ${proc.stderr.toString().trim()}`);
  return proc.stdout.toString().trim();
}

const deps: ThreadDeps = {
  env: process.env,
  connect: () => connectSupervisor(),
  addWorktree: ({ repo, branch, context }) => spawnText(["cue-worktree", "add", branch, "--context", context, "-C", repo]),
  projectContexts: (address) => {
    const contexts = JSON.parse(
      spawnText(["cue", "context", "list", "--root", address, "--archived", "--json"]),
    ) as { context: string; scope: string }[];
    return [address, ...contexts.map((c) => `${c.scope}/${c.context}`)];
  },
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  now: () => Date.now(),
};

type Flags = Record<string, string | true>;

function parse(args: string[], valued: string[], booleans: string[]): { positional: string[]; flags: Flags } | null {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (valued.includes(arg) && args[i + 1] !== undefined && !(arg in flags)) flags[arg] = args[++i];
    else if (booleans.includes(arg) && !(arg in flags)) flags[arg] = true;
    else if (arg.startsWith("--")) return null;
    else positional.push(arg);
  }
  return { positional, flags };
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "report") return report(deps, rest);
  if (command === "turn-ended") return runHook(rest);
  if (command === "start") {
    const parsed = parse(rest, ["--repo", "--branch", "--agent", "--model", "--prompt"], ["--wait"]);
    if (parsed && parsed.positional.length === 1) {
      const f = parsed.flags;
      const options: StartOptions = { task: parsed.positional[0], wait: f["--wait"] === true };
      if (typeof f["--repo"] === "string") options.repo = f["--repo"];
      if (typeof f["--branch"] === "string") options.branch = f["--branch"];
      if (typeof f["--agent"] === "string") options.agent = f["--agent"];
      if (typeof f["--model"] === "string") options.model = f["--model"];
      if (typeof f["--prompt"] === "string") options.prompt = f["--prompt"];
      return start(deps, options);
    }
  }
  if (command === "send") {
    const parsed = parse(rest, [], ["--wait"]);
    if (parsed && parsed.positional.length === 2 && parsed.positional[1] !== "") {
      return send(deps, { thread: parsed.positional[0], prompt: parsed.positional[1], wait: parsed.flags["--wait"] === true });
    }
  }
  if (command === "status") {
    const parsed = parse(rest, ["--project"], []);
    if (parsed && parsed.positional.length <= 1) {
      return status(deps, {
        ...(parsed.positional[0] !== undefined ? { thread: parsed.positional[0] } : {}),
        ...(typeof parsed.flags["--project"] === "string" ? { project: parsed.flags["--project"] } : {}),
      });
    }
  }
  if (command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

process.exit(await main(process.argv.slice(2)));
