import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseProject, contextLabel, isContextAddress, parseAddresses, parseScopes, projectRepos } from "../src/project.js";

test("context addresses have exactly three non-empty segments", () => {
  assert.equal(isContextAddress("palekiwi-labs/cue-platform/projects"), true);
  assert.equal(isContextAddress("main"), false);
  assert.equal(isContextAddress("a/b"), false);
  assert.equal(isContextAddress("a/b/c/d"), false);
  assert.equal(isContextAddress("a//c"), false);
});

test("scopes are the unique first two segments of the subtree listing", () => {
  const listing = "palekiwi-labs/cue/update-any-key\npalekiwi-labs/cue-platform/projects\n\npalekiwi-labs/cue/other\n";
  assert.deepEqual(parseScopes(parseAddresses(listing)), ["palekiwi-labs/cue", "palekiwi-labs/cue-platform"]);
  assert.deepEqual(parseScopes(["bad", "x/y"]), []);
});

test("repos map scopes to checkouts and skip missing ones", () => {
  const repos = projectRepos(["a/one", "a/two"], "/code", (p) => p === "/code/a/two");
  assert.deepEqual(repos, [{ slug: "a/two", path: "/code/a/two" }]);
});

test("the flag wins; otherwise the session must be a listed project", () => {
  let listed = 0;
  const projects = (): string[] => {
    listed++;
    return ["a/b/proj"];
  };
  assert.equal(chooseProject("x/y/z", "a/b/proj", projects), "x/y/z");
  assert.equal(chooseProject(undefined, "a/b/proj", projects), "a/b/proj");
  assert.equal(chooseProject(undefined, "a/b/other", projects), null);
  assert.equal(listed, 2);
  assert.equal(chooseProject(undefined, "main", projects), null);
  assert.equal(chooseProject(undefined, null, projects), null);
  assert.equal(listed, 2);
});

test("context labels abbreviate subtree contexts and mark unlinked branches", () => {
  const subtree = new Set(["a/b/proj", "a/c/sub"]);
  assert.equal(contextLabel("a/c/sub", subtree), "sub");
  assert.equal(contextLabel("a/b/elsewhere", subtree), "a/b/elsewhere");
  assert.equal(contextLabel(null, subtree), "-");
});
