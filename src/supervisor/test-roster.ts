import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEST_ROSTER = {
  timeoutSec: 120,
  models: {
    flash: { id: "google/gemini-3.8-flash" },
    bogus: { id: "google/no-such-model" },
  },
  agents: {
    test: { description: "Test agent.", models: ["flash", "bogus"] },
  },
};

/** Writes a roster file into a fresh temporary directory and returns its path. */
export function writeRoster(roster: unknown = TEST_ROSTER): string {
  const path = join(mkdtempSync(join(tmpdir(), "sup-roster-")), "agents.json");
  writeFileSync(path, JSON.stringify(roster));
  return path;
}
