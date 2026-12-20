import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

function submit(args: string[], stdin?: string) {
  const proc = Bun.spawnSync([process.execPath, CLI, "submit", ...args], {
    env: { PATH: process.env.PATH, CUE_NATS_URL: "nats://127.0.0.1:1" },
    stdin: stdin === undefined ? "ignore" : Buffer.from(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

const VALID_SPEC = JSON.stringify({ runs: [{ cwd: "/tmp", context: "c", prompt: "p", agent: "explore" }] });

describe("cue-supervisor submit", () => {
  test("an invalid spec on stdin exits 2 before connecting", () => {
    const out = submit(["-"], JSON.stringify({ runs: [], extra: 1 }));
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("invalid spec");
  });

  test("malformed JSON in a file exits 2", () => {
    const path = join(mkdtempSync(join(tmpdir(), "sup-cli-")), "spec.json");
    writeFileSync(path, "{");
    const out = submit([path]);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("invalid spec");
  });

  test("an unreachable supervisor exits 3", () => {
    const out = submit(["--detach"], VALID_SPEC);
    expect(out.exitCode).toBe(3);
    expect(out.stderr).toContain("unavailable");
    expect(out.stdout).toBe("");
  });

  test("a missing spec file exits 2", () => {
    const out = submit([join(mkdtempSync(join(tmpdir(), "sup-cli-")), "absent.json")]);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("invalid spec");
  });

  test("a missing compat spec file exits 2", () => {
    const out = submit(["--wait", "--spec", join(mkdtempSync(join(tmpdir(), "sup-cli-")), "absent.json")]);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("invalid spec");
  });

  for (const args of [["--detach", "--detach"], ["--request-id", "a", "--request-id", "b"], ["a.json", "b.json"]]) {
    test(`repeated ${args[0]} prints usage and exits 2`, () => {
      const out = submit(args);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain("usage:");
    });
  }

  test("unknown arguments print usage and exit 2", () => {
    const out = submit(["--bogus"]);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("usage:");
  });
});

describe("cue-supervisor status and cancel", () => {
  function runCli(args: string[]) {
    const proc = Bun.spawnSync([process.execPath, CLI, ...args], {
      env: { PATH: process.env.PATH, CUE_NATS_URL: "nats://127.0.0.1:1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
  }

  for (const command of ["status", "cancel"]) {
    test(`${command} with an unreachable supervisor exits 3`, () => {
      const out = runCli([command, "run", "r1"]);
      expect(out.exitCode).toBe(3);
      expect(out.stderr).toContain("unavailable");
    });

    test(`${command} without a target kind prints usage`, () => {
      const out = runCli([command, "r1"]);
      expect(out.exitCode).toBe(2);
      expect(out.stderr).toContain("usage:");
    });
  }

  test("trailing arguments after the id print usage", () => {
    const out = runCli(["status", "run", "r1", "extra"]);
    expect(out.exitCode).toBe(2);
    expect(out.stderr).toContain("usage:");
  });

  test("local run and reconcile are gone", () => {
    expect(runCli(["run", "spec.json"]).stderr).toContain("usage:");
    expect(runCli(["reconcile"]).stderr).toContain("usage:");
  });
});
