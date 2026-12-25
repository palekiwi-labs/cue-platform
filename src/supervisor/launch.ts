import { join } from "node:path";
import type { Resolution, ResolvedAgent } from "./roster";
import type { RunSpec } from "./spec";

export const REPORT_FILE = "report.json";

export const ENV_ALLOWLIST = [
  "PATH",
  "http_proxy",
  "HTTP_PROXY",
  "https_proxy",
  "HTTPS_PROXY",
  "no_proxy",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "NIX_SSL_CERT_FILE",
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "ZAI_API_KEY",
  "GH_TOKEN",
  "TYPESAFE_API_KEY",
  "CUE_NATS_URL",
  "CUE_NATS_JS_DOMAIN",
  "NIX_PATH",
  "NIX_PROFILES",
  "NIX_USER_PROFILE_DIR",
  "NIXPKGS_CONFIG",
  "PI_SKIP_VERSION_CHECK",
  "PI_TELEMETRY",
  "CUE_STORE",
];

const RUNNER_SCRIPT =
  'printf \'{"pid":%s,"startedAt":%s}\\n\' "$$" "$(date +%s%3N)" > started.json.tmp' +
  " && mv started.json.tmp started.json; " +
  'cd "$0" || { echo "runner: cannot chdir to $0" >&2; exit 200; }; exec "$@"';

export interface UnitParams {
  runId: string;
  batchId: string;
  label?: string;
  job?: string;
  runDir: string;
  spec: RunSpec;
  resolved: Resolution;
  sessionId: string;
  piPath: string;
  shPath: string;
  finalizeCommand: string[];
  env: NodeJS.ProcessEnv;
}

export function unitName(runId: string): string {
  return `cue-run-${runId}.service`;
}

export function sliceName(batchId: string): string {
  return `cue-runs-${batchId}.slice`;
}

export const PI_ISOLATION_FLAGS = [
  "--no-extensions",
  "--no-skills",
  "--no-context-files",
  "--no-prompt-templates",
  "--no-mcp",
  "--no-approve",
];

function agentArgs(agent: ResolvedAgent): string[] {
  const args: string[] = [];
  if (agent.isolated) args.push(...PI_ISOLATION_FLAGS);
  for (const extension of agent.extensions ?? []) args.push("-e", extension);
  if (agent.thinking !== undefined) args.push("--thinking", agent.thinking);
  if (agent.tools !== undefined) {
    if (agent.tools.length === 0) args.push("--no-tools");
    else args.push("--tools", agent.tools.join(","));
  }
  for (const prompt of agent.isolatedSystemPrompts ?? []) args.push("--append-system-prompt", prompt.file);
  if (agent.systemPromptFile !== undefined) args.push("--append-system-prompt", agent.systemPromptFile);
  return args;
}

export function piArgv(params: Pick<UnitParams, "piPath" | "runDir" | "sessionId" | "spec" | "resolved">): string[] {
  return [
    params.piPath,
    "-p",
    "--mode",
    "json",
    "--model",
    params.resolved.model.id,
    ...(params.spec.session !== undefined
      ? ["--session", params.spec.session]
      : ["--session-dir", join(params.runDir, "session"), "--session-id", params.sessionId]),
    ...agentArgs(params.resolved.agent),
    params.spec.prompt,
  ];
}

/** Builds the systemd-run argv launching one run as a transient user unit. */
export function systemdRunArgv(params: UnitParams): string[] {
  const forwarded = ENV_ALLOWLIST.filter((name) => params.env[name] !== undefined).map(
    (name) => `--setenv=${name}`,
  );
  return [
    "systemd-run",
    "--user",
    "--quiet",
    "--collect",
    "--expand-environment=no",
    `--unit=${unitName(params.runId)}`,
    `--slice=${sliceName(params.batchId)}`,
    `--working-directory=${params.runDir}`,
    ...forwarded,
    `--setenv=CUE_CONTEXT=${params.spec.context}`,
    `--setenv=CUE_AGENT_NAME=${params.resolved.agent.name}`,
    `--setenv=CUE_BATCH_ID=${params.batchId}`,
    `--setenv=CUE_RUN_ID=${params.runId}`,
    ...(params.spec.session !== undefined ? [`--setenv=CUE_REPORT_PATH=${join(params.runDir, REPORT_FILE)}`] : []),
    ...(params.label !== undefined ? [`--setenv=CUE_BATCH_LABEL=${params.label}`] : []),
    ...(params.job !== undefined ? [`--setenv=CUE_BATCH_JOB=${params.job}`] : []),
    "--property=KillMode=control-group",
    "--property=TimeoutStopSec=10",
    `--property=RuntimeMaxSec=${params.resolved.timeoutSec}`,
    `--property=StandardOutput=file:${join(params.runDir, "events.jsonl")}`,
    `--property=StandardError=file:${join(params.runDir, "diagnostics.log")}`,
    `--property=ExecStopPost=${params.finalizeCommand.join(" ")}`,
    params.shPath,
    "-c",
    RUNNER_SCRIPT,
    params.spec.cwd,
    ...piArgv(params),
  ];
}
