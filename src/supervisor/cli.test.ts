import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { TEST_ROSTER, writeRoster } from "./test-roster";

const CLI = join(import.meta.dir, "cli.ts");

function agents(roster: string) {
  const proc = Bun.spawnSync([process.execPath, CLI, "agents"], {
    env: { PATH: process.env.PATH, CUE_SUPERVISOR_ROSTER: roster },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

describe("cue-supervisor agents", () => {
  test("prints the parsed roster without a daemon", () => {
    const out = agents(writeRoster());
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual(TEST_ROSTER);
  });

  test("a malformed roster exits 2 naming the file and field", () => {
    const path = writeRoster({ ...TEST_ROSTER, timeoutSec: 0 });
    const out = agents(path);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain(`roster ${path}: roster.timeoutSec`);
  });
});
