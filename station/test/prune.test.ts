import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { worktreeLayout } from "../../src/lib/worktree-paths.js";
import { pruneReviews } from "../src/prune.js";
import { ensureWorktree } from "../src/source.js";
import { gitFixture } from "./feedback-fixture.js";

test("station clean removes snapshots from the cache and from the old in-tree location", async () => {
  const f = gitFixture();
  try {
    const legacy = join(f.repo, "worktrees", "review", "pr-9");
    const cached = join(worktreeLayout().stationReviews(f.repo), "pr-10");
    await ensureWorktree(f.repo, legacy, f.head);
    await ensureWorktree(f.repo, cached, f.head);
    assert.deepEqual(await pruneReviews(f.repo, new Set()), { removed: [9, 10], kept: [] });
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(cached), false);
    assert.equal(f.git("-C", f.repo, "worktree", "list", "--porcelain").includes("pr-"), false);
  } finally {
    f.cleanup();
  }
});

test("station clean keeps the snapshots of open PRs", async () => {
  const f = gitFixture();
  try {
    const legacy = join(f.repo, "worktrees", "review", "pr-9");
    const cached = join(worktreeLayout().stationReviews(f.repo), "pr-10");
    await ensureWorktree(f.repo, legacy, f.head);
    await ensureWorktree(f.repo, cached, f.head);
    assert.deepEqual(await pruneReviews(f.repo, new Set([10])), { removed: [9], kept: [] });
    assert.equal(existsSync(legacy), false);
    assert.equal(existsSync(cached), true);
  } finally {
    f.cleanup();
  }
});
