import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SupervisorError, type SupervisorClient } from "../pi/lib/supervisor-nats";
import { batchStatus } from "./submit";

const RESULT = { outcome: "succeeded" };

function client(handler: (operation: string, body: { kind: string }) => unknown): SupervisorClient {
  return {
    async request<T>(operation: string, body: unknown) {
      return handler(operation, body as { kind: string }) as T;
    },
    async close() {},
  };
}

describe("batchStatus", () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.CUE_SUPERVISOR_STATE;
    const root = mkdtempSync(join(tmpdir(), "sup-status-"));
    mkdirSync(join(root, "batches"));
    writeFileSync(join(root, "batches", "b1.json"), JSON.stringify({ batchId: "b1", label: "l", job: "j", runIds: ["r1"] }));
    process.env.CUE_SUPERVISOR_STATE = root;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.CUE_SUPERVISOR_STATE;
    else process.env.CUE_SUPERVISOR_STATE = previous;
  });

  test("returns the daemon reply when it fits", async () => {
    const reply = { batchId: "b1", runs: [{ runId: "r1", state: "finished", result: RESULT }] };
    expect(await batchStatus(client(() => reply), "b1")).toEqual(reply as never);
  });

  test("a too-large batch reply falls back to per-run status with the batch tags", async () => {
    const status = await batchStatus(
      client((_, body) => {
        if (body.kind === "batch") throw new SupervisorError("response_too_large", "too large");
        return { runs: [{ runId: "r1", state: "finished", result: RESULT }] };
      }),
      "b1",
    );
    expect(status as unknown).toEqual({ batchId: "b1", label: "l", job: "j", runs: [{ runId: "r1", state: "finished", result: RESULT }] });
    expect(Object.keys(status)).not.toContain("runIds");
  });

  test("other errors propagate", async () => {
    const failing = client(() => {
      throw new SupervisorError("unavailable", "down");
    });
    await expect(batchStatus(failing, "b1")).rejects.toThrow("down");
  });
});
