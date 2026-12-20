import { afterEach, expect, test, spyOn } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiReply, handleRequest } from "./api";
import type { LaunchEnvironment } from "./run";
import { readJsonIfExists, writeJsonAtomic } from "./store";
import { writeRoster } from "./test-roster";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function environment(): LaunchEnvironment {
  const root = mkdtempSync(join(tmpdir(), "sup-api-"));
  roots.push(root);
  return {
    root, piPath: "/bin/true", shPath: "/bin/sh", finalizeCommand: () => ["/bin/true"],
    env: { CUE_SUPERVISOR_ROSTER: writeRoster() },
  };
}
const request = { requestId: "test-1", spec: { runs: [{ cwd: "/tmp", context: "supervisor-design", prompt: "test", agent: "test" }] } };

test("acceptance and dedup persist before launch, including restart and conflict", () => {
  const env = environment();
  let launches = 0;
  const spawn = spyOn(Bun, "spawnSync").mockImplementation((() => {
    launches++;
    const files = readdirSync(join(env.root, "batches"));
    const accepted = readJsonIfExists<any>(join(env.root, "batches", files[0]!));
    expect(accepted.requestId).toBe(request.requestId);
    expect(accepted.runIds).toHaveLength(1);
    return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }) as any);
  try {
    const first = handleRequest("submit", request, env);
    expect(handleRequest("submit", JSON.parse(JSON.stringify(request)), { ...env })).toEqual(first);
    expect(launches).toBe(1);
    expect(apiReply("submit", { ...request, spec: { runs: [{ ...request.spec.runs[0], prompt: "changed" }] } }, env))
      .toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(launches).toBe(1);
    const { runIds, batchId } = first as { runIds: string[]; batchId: string };
    writeJsonAtomic(join(env.root, "runs", runIds[0]!, "result.json"), { outcome: "succeeded", text: "done" });
    expect(handleRequest("status", { kind: "batch", batchId }, env)).toMatchObject({
      batchId,
      runs: [{ runId: runIds[0], state: "finished", result: { outcome: "succeeded" } }],
    });
    expect(apiReply("result", { kind: "batch", batchId }, env)).toMatchObject({
      ok: false, error: { code: "invalid_request" },
    });
    expect(handleRequest("cancel", { kind: "run", runId: runIds[0] }, env)).toMatchObject({ alreadyFinished: runIds });
  } finally { spawn.mockRestore(); }
});

test("invalid requests and traversal are rejected without acceptance", () => {
  const env = environment();
  for (const input of [null, [], {}, { ...request, requestId: "../bad" },
    { ...request, spec: { runs: [{ cwd: "relative", context: "x", prompt: "x", agent: "test" }] } }]) {
    expect(apiReply("submit", input, env)).toMatchObject({ ok: false });
  }
  const run = request.spec.runs[0];
  for (const bad of [{ ...run, agent: "nope" }, { ...run, model: "other" }, { cwd: "/tmp", context: "x", prompt: "x" }]) {
    expect(apiReply("submit", { ...request, spec: { runs: [bad] } }, env))
      .toMatchObject({ ok: false, error: { code: "invalid_request" } });
  }
  expect(apiReply("status", { kind: "run", runId: "../bad" }, env)).toMatchObject({ ok: false });
  expect(apiReply("submit", { ...request, spec: { ...request.spec, label: "" } }, env))
    .toMatchObject({ ok: false, error: { code: "invalid_request" } });
  expect(apiReply("submit", { ...request, spec: { ...request.spec, extra: 1 } }, env))
    .toMatchObject({ ok: false, error: { code: "invalid_request" } });
  expect(apiReply("status", { kind: "batch", batchId: "missing" }, env)).toMatchObject({ ok: false, error: { code: "not_found" } });
  expect(readdirSync(env.root)).toEqual([]);
});

test("submit records the resolution read from the roster at that submit", () => {
  const env = environment();
  const prompt = join(env.root, "prompt.md");
  writeFileSync(prompt, "You explore.");
  const roster = (agents: object) => writeJsonAtomic(env.env.CUE_SUPERVISOR_ROSTER!, {
    timeoutSec: 900, models: { flash: { id: "google/flash", thinking: "low" } }, agents,
  });
  roster({ test: { description: "t", models: ["flash"], systemPromptFile: prompt, tools: ["read"], timeoutSec: 60 } });
  const argvs: string[][] = [];
  const spawn = spyOn(Bun, "spawnSync").mockImplementation(((argv: string[]) => {
    argvs.push(argv);
    return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }) as any);
  try {
    const { runIds } = handleRequest("submit", request, env) as { runIds: string[] };
    expect(readJsonIfExists<any>(join(env.root, "runs", runIds[0]!, "run.json")).resolved).toEqual({
      agent: {
        name: "test", systemPromptFile: prompt, tools: ["read"], thinking: "low",
        systemPromptSha256: new Bun.CryptoHasher("sha256").update("You explore.").digest("hex"),
      },
      model: { alias: "flash", id: "google/flash" },
      timeoutSec: 60,
    });
    expect(argvs[0]).toContain("--property=RuntimeMaxSec=60");
    roster({});
    expect(apiReply("submit", { ...request, requestId: "test-2" }, env))
      .toMatchObject({ ok: false, error: { code: "invalid_request", message: expect.stringContaining("unknown agent test") } });
  } finally { spawn.mockRestore(); }
});

test("label and job are recorded, returned and set on child runs", () => {
  const env = environment();
  const argvs: string[][] = [];
  const spawn = spyOn(Bun, "spawnSync").mockImplementation(((argv: string[]) => {
    argvs.push(argv);
    return { exitCode: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }) as any);
  try {
    const tagged = { requestId: "test-tags", spec: { ...request.spec, label: "review pr-12", job: "review-7" } };
    const accepted = handleRequest("submit", tagged, env) as { batchId: string; runIds: string[] };
    expect(accepted).toMatchObject({ label: "review pr-12", job: "review-7" });
    expect(readJsonIfExists<any>(join(env.root, "batches", `${accepted.batchId}.json`)))
      .toMatchObject({ label: "review pr-12", job: "review-7" });
    expect(argvs[0]).toEqual(expect.arrayContaining([
      `--setenv=CUE_BATCH_ID=${accepted.batchId}`,
      "--setenv=CUE_BATCH_LABEL=review pr-12",
      "--setenv=CUE_BATCH_JOB=review-7",
    ]));
  } finally { spawn.mockRestore(); }
});
