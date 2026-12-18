export type TreeRow =
  | { kind: "dir"; depth: number; name: string; path: string }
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
  const walk = (dir: Dir, depth: number, prefix: string): void => {
    for (const key of [...dir.dirs.keys()].sort(byName)) {
      let name = key;
      let sub = dir.dirs.get(key) as Dir;
      while (sub.files.length === 0 && sub.dirs.size === 1) {
        const [childName, child] = [...sub.dirs.entries()][0] as [string, Dir];
        name = `${name}/${childName}`;
        sub = child;
      }
      const path = `${prefix}${name}`;
      rows.push({ kind: "dir", depth, name, path });
      walk(sub, depth + 1, `${path}/`);
    }
    for (const f of [...dir.files].sort((a, b) => byName(a.name, b.name))) {
      rows.push({ kind: "file", depth, name: f.name, index: f.index });
    }
  };
  walk(root, 0, "");
  return rows;
}

/** Returns the rows left visible when the directories whose paths are in collapsed are folded. */
export function visibleRows(rows: TreeRow[], collapsed: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];
  let hideBelow = -1;
  for (const row of rows) {
    if (hideBelow >= 0 && row.depth > hideBelow) continue;
    hideBelow = -1;
    out.push(row);
    if (row.kind === "dir" && collapsed.has(row.path)) hideBelow = row.depth;
  }
  return out;
}

/** Returns the index of the directory row containing rows[i], or -1 at the top level. */
export function parentRow(rows: TreeRow[], i: number): number {
  const depth = rows[i]?.depth ?? 0;
  for (let r = i - 1; r >= 0; r--) if ((rows[r] as TreeRow).depth < depth) return r;
  return -1;
}

/** Returns the paths of the directory rows that contain the file row for index. */
export function dirsOf(rows: TreeRow[], index: number): string[] {
  const i = rows.findIndex((r) => r.kind === "file" && r.index === index);
  const out: string[] = [];
  for (let r = parentRow(rows, i); r >= 0; r = parentRow(rows, r)) out.push((rows[r] as { path: string }).path);
  return out;
}

/** Returns the indexes of paths in the order their file rows appear in the tree. */
export function treeOrder(paths: string[]): number[] {
  return buildTree(paths).flatMap((r) => (r.kind === "file" ? [r.index] : []));
}

/** Shortens text to width by cutting its middle. */
export function middleTruncate(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= 1) return text.slice(0, Math.max(0, width));
  const tail = Math.ceil((width - 1) / 2);
  const head = width - 1 - tail;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}
