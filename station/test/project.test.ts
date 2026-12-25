import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  type BranchLinks,
  chooseProject,
  type DiscoverDeps,
  discoverRepos,
  isCheckout,
  isContextAddress,
  parseAddresses,
  parseBranchLinks,
  parseScopes,
  projectRepos,
  readLinks,
} from "../src/project.js";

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

test("branch links are parsed from git config --get-regexp output", () => {
  const out = "branch.feat/x.cue-context a/b/proj\nbranch.main.cue-context  a/b/other \nbranch.release.1.2.cue-context a/b/c\n\n";
  assert.deepEqual([...parseBranchLinks(out)], [["feat/x", "a/b/proj"], ["main", "a/b/other"], ["release.1.2", "a/b/c"]]);
});

function fakeDeps(
  tree: Record<string, string[]>,
  checkouts: string[],
  links: Record<string, BranchLinks | Error>,
  real: Record<string, string> = {},
): DiscoverDeps {
  return {
    realpath: (path) => real[path] ?? path,
    listDirs: (dir) => tree[dir] ?? [],
    isCheckout: (path) => checkouts.includes(path),
    readLinks: async (path) => {
      const l = links[path];
      if (l instanceof Error) throw l;
      return l ?? new Map();
    },
  };
}

const subtree = new Set(["a/core/proj", "a/core/child"]);

test("repos come from subtree scopes and from branches linked into the subtree", async () => {
  const deps = fakeDeps(
    { "/code": ["a", "b"], "/code/a": ["core", "nolink", "outside"], "/code/b": ["linked", "plain"] },
    ["/code/a/core", "/code/a/nolink", "/code/a/outside", "/code/b/linked"],
    {
      "/code/a/outside": new Map([["feat/y", "x/y/elsewhere"]]),
      "/code/b/linked": new Map([["feat/x", "a/core/child"]]),
    },
  );
  const repos = await discoverRepos(subtree, "/code", [], deps);
  assert.deepEqual(repos.map((r) => r.slug), ["a/core", "b/linked"]);
  assert.equal(repos[1]?.links.get("feat/x"), "a/core/child");
});

test("directories that are not checkouts are neither read nor listed", async () => {
  const listed: string[] = [];
  const deps = fakeDeps({ "/code": ["a"], "/code/a": ["core", "notes"] }, ["/code/a/core"], {});
  const read = deps.readLinks;
  deps.readLinks = (path) => {
    listed.push(path);
    return read(path);
  };
  const repos = await discoverRepos(subtree, "/code", [], deps);
  assert.deepEqual(repos.map((r) => r.path), ["/code/a/core"]);
  assert.deepEqual(listed, ["/code/a/core"]);
});

test("a failing git read counts as no links", async () => {
  const deps = fakeDeps({ "/code": ["a", "b"], "/code/a": ["core"], "/code/b": ["broken"] }, ["/code/a/core", "/code/b/broken"], {
    "/code/a/core": new Error("boom"),
    "/code/b/broken": new Error("boom"),
  });
  const repos = await discoverRepos(subtree, "/code", [], deps);
  assert.deepEqual(repos.map((r) => [r.slug, r.links.size]), [["a/core", 0]]);
});

test("a link to the project root address counts", async () => {
  const deps = fakeDeps({ "/code": ["b"], "/code/b": ["linked"] }, ["/code/b/linked"], {
    "/code/b/linked": new Map([["feat/x", "a/core/proj"]]),
  });
  assert.deepEqual((await discoverRepos(subtree, "/code", [], deps)).map((r) => r.slug), ["b/linked"]);
});

test("scopes match the checkout directory regardless of case", async () => {
  const deps = fakeDeps({ "/code": ["A"], "/code/A": ["Core"] }, ["/code/A/Core"], {});
  assert.deepEqual((await discoverRepos(subtree, "/code", [], deps)).map((r) => r.slug), ["A/Core"]);
});

test("the current repo reached through a symlink is not listed twice", async () => {
  const deps = fakeDeps({ "/code": ["a"], "/code/a": ["core"] }, ["/code/a/core"], {}, { "/link/a/core": "/code/a/core" });
  const repos = await discoverRepos(subtree, "/code", [{ slug: "acme/core", path: "/link/a/core" }], deps);
  assert.deepEqual(repos.map((r) => [r.slug, r.path]), [["a/core", "/code/a/core"]]);
});

test("projectRepos scans the given code dir and adds the current repo once", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "station-project-")));
  mkdirSync(join(dir, "code", "a", "core", ".git"), { recursive: true });
  mkdirSync(join(dir, "code", "b", "plain"), { recursive: true });
  symlinkSync(join(dir, "code"), join(dir, "alias"));
  const deps = fakeDeps({}, [], {});
  const fs: DiscoverDeps = {
    listDirs: (d) => (d === join(dir, "code") ? ["a", "b"] : d === join(dir, "code", "a") ? ["core"] : d === join(dir, "code", "b") ? ["plain"] : []),
    isCheckout,
    readLinks: deps.readLinks,
    realpath: (p) => realpathSync(p),
  };
  const project = { address: "a/core/proj", subtree };
  const repos = await projectRepos(project, { slug: "x/other", path: join(dir, "alias", "a", "core") }, join(dir, "code"), fs);
  assert.deepEqual(repos.map((r) => r.slug), ["a/core"]);
});

test("the current repo outside the code dir is considered once", async () => {
  const deps = fakeDeps({ "/code": ["a"], "/code/a": ["core"] }, ["/code/a/core"], {
    "/elsewhere/r": new Map([["feat/z", "a/core/proj"]]),
  });
  const repos = await discoverRepos(subtree, "/code", [{ slug: "c/r", path: "/elsewhere/r" }, { slug: "a/core", path: "/code/a/core" }], deps);
  assert.deepEqual(repos.map((r) => r.path), ["/code/a/core", "/elsewhere/r"]);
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

test("a .git file or directory marks a checkout; other directories are not", () => {
  const dir = mkdtempSync(join(tmpdir(), "station-project-"));
  mkdirSync(join(dir, "repo", ".git"), { recursive: true });
  mkdirSync(join(dir, "worktree"));
  writeFileSync(join(dir, "worktree", ".git"), "gitdir: /elsewhere\n");
  mkdirSync(join(dir, "plain"));
  assert.equal(isCheckout(join(dir, "repo")), true);
  assert.equal(isCheckout(join(dir, "worktree")), true);
  assert.equal(isCheckout(join(dir, "plain")), false);
});

test("git link reads: links of a repo, none for a repo without links or a non-repo", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "station-project-"));
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = dir;
  t.after(() => {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = ceiling;
  });
  const repo = join(dir, "repo");
  execFileSync("git", ["init", "-q", repo]);
  assert.equal((await readLinks(repo)).size, 0);
  execFileSync("git", ["-C", repo, "config", "branch.feat/x.cue-context", "a/b/c"]);
  assert.deepEqual([...(await readLinks(repo))], [["feat/x", "a/b/c"]]);
  mkdirSync(join(dir, "plain"));
  assert.equal((await readLinks(join(dir, "plain"))).size, 0);
});
