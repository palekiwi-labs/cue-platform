export type TreeRow =
  | { kind: "dir"; depth: number; name: string }
  | { kind: "file"; depth: number; name: string; index: number };

interface Dir {
  dirs: Map<string, Dir>;
  files: { name: string; index: number }[];
}

function emptyDir(): Dir {
  return { dirs: new Map(), files: [] };
}

function byName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Builds the rows of a directory tree over paths: directories before files, each sorted by name, single-child directory chains joined into one row. */
export function buildTree(paths: string[]): TreeRow[] {
  const root = emptyDir();
  paths.forEach((path, index) => {
    const parts = path.split("/");
    const name = parts.pop() as string;
    let dir = root;
    for (const part of parts) {
      let next = dir.dirs.get(part);
      if (next === undefined) {
        next = emptyDir();
        dir.dirs.set(part, next);
      }
      dir = next;
    }
    dir.files.push({ name, index });
  });
  const rows: TreeRow[] = [];
  const walk = (dir: Dir, depth: number): void => {
    for (const key of [...dir.dirs.keys()].sort(byName)) {
      let name = key;
      let sub = dir.dirs.get(key) as Dir;
      while (sub.files.length === 0 && sub.dirs.size === 1) {
        const [childName, child] = [...sub.dirs.entries()][0] as [string, Dir];
        name = `${name}/${childName}`;
        sub = child;
      }
      rows.push({ kind: "dir", depth, name });
      walk(sub, depth + 1);
    }
    for (const f of [...dir.files].sort((a, b) => byName(a.name, b.name))) {
      rows.push({ kind: "file", depth, name: f.name, index: f.index });
    }
  };
  walk(root, 0);
  return rows;
}

/** Returns the indexes of paths in the order their file rows appear in the tree. */
export function treeOrder(paths: string[]): number[] {
  return buildTree(paths).flatMap((r) => (r.kind === "file" ? [r.index] : []));
}

const TEST_DIR = /(^|\/)(test|tests|spec|specs|__tests__)\//;
const TEST_FILE = /([._-](test|spec)\.[^/]+$)|(^|\/)test_[^/]+$/;

/** Whether a path looks like a test or spec file. */
export function isTestPath(path: string): boolean {
  return TEST_DIR.test(path) || TEST_FILE.test(path);
}

/** Shortens text to width by cutting its middle. */
export function middleTruncate(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= 1) return text.slice(0, Math.max(0, width));
  const tail = Math.ceil((width - 1) / 2);
  const head = width - 1 - tail;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}
