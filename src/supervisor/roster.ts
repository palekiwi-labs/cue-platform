import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { NAME_PATTERN, THINKING_LEVELS, type BatchSpec, type RunSpec, type Thinking } from "./spec";

export interface ModelAlias {
  id: string;
  thinking?: Thinking;
}

export interface RosterAgent {
  description: string;
  models: string[];
  systemPromptFile?: string;
  tools?: string[];
  thinking?: Thinking;
  extensions?: string[];
  isolated?: boolean;
  timeoutSec?: number;
}

/** The global agent roster: model aliases, agents and the default run timeout. */
export interface Roster {
  timeoutSec: number;
  models: Record<string, ModelAlias>;
  agents: Record<string, RosterAgent>;
  isolatedSystemPromptFiles?: string[];
}

export interface ResolvedAgent {
  name: string;
  systemPromptFile?: string;
  systemPromptSha256?: string;
  tools?: string[];
  thinking?: Thinking;
  extensions?: string[];
  isolated?: boolean;
  isolatedSystemPrompts?: { file: string; sha256: string }[];
}

/** What a run resolved to at submit; recorded with the run. */
export interface Resolution {
  agent: ResolvedAgent;
  model: { alias: string; id: string };
  timeoutSec: number;
}

/** The roster file is missing, unreadable or malformed. */
export class RosterError extends Error {}

/** A run names an agent or model the roster does not allow. */
export class ResolveError extends Error {}

function fail(path: string, message: string): never {
  throw new RosterError(`${path}: ${message}`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object");
  return value as Record<string, unknown>;
}

function only(value: Record<string, unknown>, known: string[], path: string): void {
  for (const key of Object.keys(value)) if (!known.includes(key)) fail(path, `unknown field ${key}`);
}

function positiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) fail(path, "must be a positive integer");
  return value;
}

function nonEmpty(value: unknown, path: string): string {
  if (typeof value !== "string" || value === "") fail(path, "must be a non-empty string");
  return value;
}

function absolute(value: unknown, path: string): string {
  if (typeof value !== "string" || !isAbsolute(value)) fail(path, "must be an absolute path");
  return value;
}

function thinking(value: unknown, path: string): Thinking {
  if (!(THINKING_LEVELS as readonly unknown[]).includes(value)) fail(path, `must be one of ${THINKING_LEVELS.join(", ")}`);
  return value as Thinking;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "must be an array");
  return value;
}

function parseModel(value: unknown, path: string): ModelAlias {
  const model = record(value, path);
  only(model, ["id", "thinking"], path);
  return {
    id: nonEmpty(model.id, `${path}.id`),
    ...(model.thinking !== undefined ? { thinking: thinking(model.thinking, `${path}.thinking`) } : {}),
  };
}

function parseAgent(value: unknown, path: string, models: Record<string, ModelAlias>): RosterAgent {
  const agent = record(value, path);
  only(agent, ["description", "models", "systemPromptFile", "tools", "thinking", "extensions", "isolated", "timeoutSec"], path);
  const allowed = list(agent.models, `${path}.models`).map((alias, i) => nonEmpty(alias, `${path}.models[${i}]`));
  if (allowed.length === 0) fail(`${path}.models`, "must list at least one model alias");
  allowed.forEach((alias, i) => {
    if (!Object.hasOwn(models, alias)) fail(`${path}.models[${i}]`, `unknown model alias ${alias}`);
    if (allowed.indexOf(alias) !== i) fail(`${path}.models[${i}]`, `duplicate model alias ${alias}`);
  });
  if (agent.isolated !== undefined && typeof agent.isolated !== "boolean") fail(`${path}.isolated`, "must be a boolean");
  return {
    description: nonEmpty(agent.description, `${path}.description`),
    models: allowed,
    ...(agent.systemPromptFile !== undefined
      ? { systemPromptFile: absolute(agent.systemPromptFile, `${path}.systemPromptFile`) }
      : {}),
    ...(agent.tools !== undefined
      ? { tools: list(agent.tools, `${path}.tools`).map((tool, i) => nonEmpty(tool, `${path}.tools[${i}]`)) }
      : {}),
    ...(agent.thinking !== undefined ? { thinking: thinking(agent.thinking, `${path}.thinking`) } : {}),
    ...(agent.extensions !== undefined
      ? { extensions: list(agent.extensions, `${path}.extensions`).map((ext, i) => absolute(ext, `${path}.extensions[${i}]`)) }
      : {}),
    ...(agent.isolated === true ? { isolated: true } : {}),
    ...(agent.timeoutSec !== undefined ? { timeoutSec: positiveInteger(agent.timeoutSec, `${path}.timeoutSec`) } : {}),
  };
}

function names(value: Record<string, unknown>, path: string): string[] {
  const keys = Object.keys(value);
  for (const key of keys) if (!NAME_PATTERN.test(key)) fail(`${path}.${key}`, "name must be 1-64 ASCII letters, digits, underscores or hyphens");
  return keys;
}

/** Validates a roster document; throws RosterError on the first problem. */
export function parseRoster(value: unknown): Roster {
  const roster = record(value, "roster");
  only(roster, ["timeoutSec", "models", "agents", "isolatedSystemPromptFiles"], "roster");
  const timeoutSec = positiveInteger(roster.timeoutSec, "roster.timeoutSec");
  const rawModels = record(roster.models, "roster.models");
  const models: Record<string, ModelAlias> = {};
  for (const alias of names(rawModels, "roster.models")) models[alias] = parseModel(rawModels[alias], `roster.models.${alias}`);
  const rawAgents = record(roster.agents, "roster.agents");
  const agents: Record<string, RosterAgent> = {};
  for (const name of names(rawAgents, "roster.agents")) {
    agents[name] = parseAgent(rawAgents[name], `roster.agents.${name}`, models);
  }
  const isolatedSystemPromptFiles = roster.isolatedSystemPromptFiles === undefined
    ? undefined
    : list(roster.isolatedSystemPromptFiles, "roster.isolatedSystemPromptFiles")
      .map((file, i) => absolute(file, `roster.isolatedSystemPromptFiles[${i}]`));
  return { timeoutSec, models, agents, ...(isolatedSystemPromptFiles !== undefined ? { isolatedSystemPromptFiles } : {}) };
}

/** `$CUE_SUPERVISOR_ROSTER`, else `cue-platform/agents.json` under the XDG config home. */
export function rosterPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CUE_SUPERVISOR_ROSTER) return env.CUE_SUPERVISOR_ROSTER;
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "cue-platform", "agents.json");
}

/** Reads and validates the roster file; never cached. */
export function loadRoster(path: string = rosterPath()): Roster {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new RosterError(`roster ${path}: ${(error as Error).message}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new RosterError(`roster ${path}: ${(error as Error).message}`);
  }
  try {
    return parseRoster(value);
  } catch (error) {
    if (error instanceof RosterError) throw new RosterError(`roster ${path}: ${error.message}`);
    throw error;
  }
}

function promptHash(name: string, file: string): string {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch (error) {
    throw new RosterError(`agent ${name}: cannot read system prompt: ${(error as Error).message}`);
  }
}

/** Resolves one run's agent, model alias and timeout against the roster. */
export function resolveRun(run: RunSpec, roster: Roster): Resolution {
  if (!Object.hasOwn(roster.agents, run.agent)) throw new ResolveError(`unknown agent ${run.agent}`);
  const agent = roster.agents[run.agent]!;
  const alias = run.model ?? agent.models[0]!;
  if (!agent.models.includes(alias)) {
    throw new ResolveError(`model ${alias} is not allowed for ${run.agent} (allowed: ${agent.models.join(", ")})`);
  }
  const model = roster.models[alias]!;
  const level = agent.thinking ?? model.thinking;
  const isolatedFiles = agent.isolated ? roster.isolatedSystemPromptFiles ?? [] : [];
  return {
    agent: {
      name: run.agent,
      ...(agent.systemPromptFile !== undefined
        ? { systemPromptFile: agent.systemPromptFile, systemPromptSha256: promptHash(run.agent, agent.systemPromptFile) }
        : {}),
      ...(agent.tools !== undefined ? { tools: agent.tools } : {}),
      ...(level !== undefined ? { thinking: level } : {}),
      ...(agent.extensions !== undefined && agent.extensions.length > 0 ? { extensions: agent.extensions } : {}),
      ...(agent.isolated ? { isolated: true } : {}),
      ...(isolatedFiles.length > 0
        ? { isolatedSystemPrompts: isolatedFiles.map((file) => ({ file, sha256: promptHash(run.agent, file) })) }
        : {}),
    },
    model: { alias, id: model.id },
    timeoutSec: run.timeoutSec ?? agent.timeoutSec ?? roster.timeoutSec,
  };
}

/** Resolves every run of a batch; throws on the first run that does not resolve. */
export function resolveBatch(spec: BatchSpec, roster: Roster): Resolution[] {
  return spec.runs.map((run, index) => {
    try {
      return resolveRun(run, roster);
    } catch (error) {
      if (error instanceof ResolveError) throw new ResolveError(`spec.runs[${index}]: ${error.message}`);
      throw error;
    }
  });
}
