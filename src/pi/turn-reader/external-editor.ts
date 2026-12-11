import { spawn } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

/** Outcome of editing text in the external editor. */
export type EditOutcome =
  | { status: "saved"; text: string }
  | { status: "unchanged" }
  | { status: "failed"; reason: string }

/** Runs `command` with `args`, inheriting the terminal; resolves to the exit code, or null when it could not start. */
export type EditorRunner = (command: string, args: string[]) => Promise<number | null>

/** The Markdown of `messages` as one document, messages separated by a rule. */
export function turnMarkdown(messages: readonly string[]): string {
  return messages.join("\n\n---\n\n")
}

/** The editor command pi uses: the externalEditor setting, then $VISUAL, then $EDITOR, else nano. */
export function editorCommand(setting: unknown, env: NodeJS.ProcessEnv = process.env): string {
  if (typeof setting === "string" && setting.trim() !== "") return setting
  return env.VISUAL || env.EDITOR || (process.platform === "win32" ? "notepad" : "nano")
}

const runInTerminal: EditorRunner = (command, args) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit", shell: process.platform === "win32" })
    child.on("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)))
    child.on("error", () => resolve(null))
  })

/**
 * Open `content` in a temp file named `name` (a Markdown file by default)
 * with the editor `command` and read it back. A non-zero exit or text equal
 * to `content` leaves it unchanged; the temp file is removed either way.
 */
export async function editExternally(
  command: string,
  content: string,
  run: EditorRunner = runInTerminal,
  name = "turn.md",
): Promise<EditOutcome> {
  const dir = mkdtempSync(join(tmpdir(), "pi-turn-"))
  const file = join(dir, basename(name) || "turn.md")
  try {
    writeFileSync(file, content + "\n", "utf-8")
    const [bin, ...args] = command.trim().split(/\s+/)
    const code = await run(bin!, [...args, file])
    if (code === null) return { status: "failed", reason: `could not start ${bin}` }
    if (code !== 0) return { status: "failed", reason: `${bin} exited with code ${code}` }
    const text = readFileSync(file, "utf-8").replace(/^\uFEFF/, "").replace(/\n$/, "")
    return text === content ? { status: "unchanged" } : { status: "saved", text }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
