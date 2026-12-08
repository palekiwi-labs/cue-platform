import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTree, isTestPath, middleTruncate, treeOrder } from "../src/file-tree.js";

test("buildTree nests files, dirs first, and joins single-child chains", () => {
  const rows = buildTree(["station/src/b.ts", "README.md", "station/src/a.ts", "station/test/a.test.ts"]);
  assert.deepEqual(
    rows.map((r) => `${"  ".repeat(r.depth)}${r.kind === "dir" ? `${r.name}/` : r.name}`),
    ["station/", "  src/", "    a.ts", "    b.ts", "  test/", "    a.test.ts", "README.md"],
  );
});

test("buildTree joins a chain down to the first dir with files", () => {
  const rows = buildTree(["a/b/c/x.ts", "a/b/c/y.ts"]);
  assert.deepEqual(rows.map((r) => [r.kind, r.depth, r.name]), [
    ["dir", 0, "a/b/c"],
    ["file", 1, "x.ts"],
    ["file", 1, "y.ts"],
  ]);
});

test("treeOrder lists path indexes in tree order", () => {
  assert.deepEqual(treeOrder(["z.md", "src/b.ts", "src/a.ts"]), [2, 1, 0]);
});

test("isTestPath matches test dirs and test file names", () => {
  for (const p of ["test/a.ts", "spec/models/user_spec.rb", "src/a.test.ts", "x/__tests__/y.js", "lib/a.spec.js"]) {
    assert.equal(isTestPath(p), true, p);
  }
  for (const p of ["src/testing.ts", "src/latest.ts", "contest/a.ts"]) assert.equal(isTestPath(p), false, p);
});

test("middleTruncate keeps both ends", () => {
  assert.equal(middleTruncate("abcdefghij", 20), "abcdefghij");
  assert.equal(middleTruncate("abcdefghij", 5), "ab…ij");
});
