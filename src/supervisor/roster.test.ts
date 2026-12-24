import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRoster, parseRoster, ResolveError, resolveBatch, resolveRun, RosterError, rosterPath } from "./roster";

const dir = mkdtempSync(join(tmpdir(), "sup-roster-test-"));
const prompt = join(dir, "explore.md");
writeFileSync(prompt, "You are explore.\n");

const document = {
  timeoutSec: 900,
  models: {
    haiku: { id: "9r/cc/claude-haiku-5-5" },
    lite: { id: "google/gemini-3.5-flash-lite", thinking: "medium" },
  },
  agents: {
    explore: {
      description: "Read-only exploration.",
      models: ["haiku", "lite"],
      systemPromptFile: prompt,
      tools: ["read", "grep"],
    },
    compactor: {
      description: "Compacts logs.",
      models: ["lite"],
      tools: [],
      thinking: "high" as const,
      extensions: ["/nix/store/x-nats/index.ts"],
      isolated: true,
      timeoutSec: 60,
    },
  },
};

const roster = parseRoster(document);
const run = { cwd: "/repo", context: "c", prompt: "look", agent: "explore" };

describe("parseRoster", () => {
  test("accepts a full roster and keeps its fields", () => {
    expect(roster.timeoutSec).toBe(900);
    expect(roster.models.lite).toEqual({ id: "google/gemini-3.5-flash-lite", thinking: "medium" });
    expect(roster.agents.compactor).toEqual(document.agents.compactor);
    expect(roster).not.toHaveProperty("isolatedSystemPromptFiles");
    expect(parseRoster({ ...document, isolatedSystemPromptFiles: ["/a.md"] }).isolatedSystemPromptFiles).toEqual(["/a.md"]);
  });

  test("rejects malformed rosters with the offending path", () => {
    const bad = (patch: object) => () => parseRoster({ ...document, ...patch });
    const agent = (fields: object) => bad({ agents: { explore: { ...document.agents.explore, ...fields } } });
    expect(bad({ timeoutSec: undefined })).toThrow("roster.timeoutSec");
    expect(bad({ extra: 1 })).toThrow("unknown field extra");
    expect(bad({ isolatedSystemPromptFiles: "/a.md" })).toThrow("roster.isolatedSystemPromptFiles: must be an array");
    expect(bad({ isolatedSystemPromptFiles: ["a.md"] })).toThrow("roster.isolatedSystemPromptFiles[0]: must be an absolute path");
    expect(bad({ models: { "a b": { id: "x" } } })).toThrow("roster.models.a b");
    expect(bad({ models: { haiku: { id: "" } } })).toThrow("roster.models.haiku.id");
    expect(bad({ models: { haiku: { id: "x", provider: "p" } } })).toThrow("unknown field provider");
    expect(agent({ models: [] })).toThrow("at least one");
    expect(agent({ models: ["sol"] })).toThrow("unknown model alias sol");
    expect(agent({ models: ["haiku", "haiku"] })).toThrow("duplicate");
    expect(agent({ systemPromptFile: "agents/explore.md" })).toThrow("systemPromptFile: must be an absolute path");
    expect(agent({ extensions: ["./ext.ts"] })).toThrow("extensions[0]: must be an absolute path");
    expect(agent({ thinking: "huge" })).toThrow("thinking");
    expect(agent({ timeoutSec: 0 })).toThrow("roster.agents.explore.timeoutSec");
    expect(agent({ harness: "pi" })).toThrow("unknown field harness");
    expect(agent({ description: undefined })).toThrow("description");
  });
});

describe("resolveRun", () => {
  test("defaults to the first allowed model and the roster timeout", () => {
    expect(resolveRun(run, roster)).toEqual({
      agent: {
        name: "explore",
        systemPromptFile: prompt,
        systemPromptSha256: createHash("sha256").update("You are explore.\n").digest("hex"),
        tools: ["read", "grep"],
      },
      model: { alias: "haiku", id: "9r/cc/claude-haiku-5-5" },
      timeoutSec: 900,
    });
  });

  test("an allowed alias picks its id and thinking", () => {
    const resolved = resolveRun({ ...run, model: "lite" }, roster);
    expect(resolved.model).toEqual({ alias: "lite", id: "google/gemini-3.5-flash-lite" });
    expect(resolved.agent.thinking).toBe("medium");
  });

  test("agent thinking, isolation, extensions and timeout override the defaults", () => {
    const resolved = resolveRun({ ...run, agent: "compactor" }, roster);
    expect(resolved.agent).toEqual({
      name: "compactor", tools: [], thinking: "high", extensions: ["/nix/store/x-nats/index.ts"], isolated: true,
    });
    expect(resolved.timeoutSec).toBe(60);
    expect(resolveRun({ ...run, agent: "compactor", timeoutSec: 5 }, roster).timeoutSec).toBe(5);
  });

  test("rejects unknown agents and disallowed models", () => {
    expect(() => resolveRun({ ...run, agent: "nope" }, roster)).toThrow(ResolveError);
    expect(() => resolveRun({ ...run, agent: "toString" }, roster)).toThrow("unknown agent toString");
    expect(() => resolveRun({ ...run, agent: "compactor", model: "haiku" }, roster))
      .toThrow("model haiku is not allowed for compactor (allowed: lite)");
  });

  test("a missing system prompt file is a roster error", () => {
    const broken = parseRoster({ ...document, agents: { explore: { ...document.agents.explore, systemPromptFile: join(dir, "gone.md") } } });
    expect(() => resolveRun(run, broken)).toThrow(RosterError);
  });

  test("isolated agents get the roster's isolated system prompts, hashed in order", () => {
    const scopeA = join(dir, "scope-a.md");
    const scopeB = join(dir, "scope-b.md");
    writeFileSync(scopeA, "scope a\n");
    writeFileSync(scopeB, "scope b\n");
    const withScope = parseRoster({ ...document, isolatedSystemPromptFiles: [scopeA, scopeB] });
    expect(resolveRun({ ...run, agent: "compactor" }, withScope).agent.isolatedSystemPrompts).toEqual([
      { file: scopeA, sha256: createHash("sha256").update("scope a\n").digest("hex") },
      { file: scopeB, sha256: createHash("sha256").update("scope b\n").digest("hex") },
    ]);
    expect(resolveRun(run, withScope).agent).not.toHaveProperty("isolatedSystemPrompts");
    const empty = parseRoster({ ...document, isolatedSystemPromptFiles: [] });
    expect(resolveRun({ ...run, agent: "compactor" }, empty).agent).not.toHaveProperty("isolatedSystemPrompts");
  });

  test("a missing isolated system prompt file is a roster error", () => {
    const broken = parseRoster({ ...document, isolatedSystemPromptFiles: [join(dir, "gone-scope.md")] });
    expect(() => resolveRun({ ...run, agent: "compactor" }, broken)).toThrow(RosterError);
  });

  test("a batch names the run that did not resolve", () => {
    expect(() => resolveBatch({ runs: [run, { ...run, agent: "nope" }] }, roster)).toThrow("spec.runs[1]: unknown agent nope");
  });
});

describe("loadRoster", () => {
  test("reads the file named by the environment, else the XDG default", () => {
    expect(rosterPath({ CUE_SUPERVISOR_ROSTER: "/r.json", XDG_CONFIG_HOME: "/x" })).toBe("/r.json");
    expect(rosterPath({ XDG_CONFIG_HOME: "/x" })).toBe("/x/cue-platform/agents.json");
    const path = join(dir, "agents.json");
    writeFileSync(path, JSON.stringify(document));
    expect(loadRoster(path)).toEqual(roster);
  });

  test("names the file in every failure", () => {
    expect(() => loadRoster(join(dir, "missing.json"))).toThrow(`roster ${join(dir, "missing.json")}`);
    const path = join(dir, "bad.json");
    writeFileSync(path, "{");
    expect(() => loadRoster(path)).toThrow(`roster ${path}`);
    writeFileSync(path, "{}");
    expect(() => loadRoster(path)).toThrow(`roster ${path}: roster.timeoutSec`);
  });
});
