import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { editExternally, editorCommand, turnMarkdown } from "./external-editor"

describe("turnMarkdown", () => {
  test("joins messages with a rule", () => {
    expect(turnMarkdown(["one"])).toBe("one")
    expect(turnMarkdown(["one", "two\n\nthree"])).toBe("one\n\n---\n\ntwo\n\nthree")
  })
})

describe("editorCommand", () => {
  test("prefers the setting, then VISUAL, then EDITOR", () => {
    expect(editorCommand("code -w", { VISUAL: "vim", EDITOR: "nano" })).toBe("code -w")
    expect(editorCommand("  ", { VISUAL: "vim", EDITOR: "nano" })).toBe("vim")
    expect(editorCommand(undefined, { EDITOR: "hx" })).toBe("hx")
  })
})

describe("editExternally", () => {
  const editing = (change: (text: string) => string | undefined, code = 0) => {
    const calls: { command: string; args: string[]; seen: string }[] = []
    const run = async (command: string, args: string[]) => {
      const file = args.at(-1)!
      const seen = readFileSync(file, "utf-8")
      calls.push({ command, args, seen })
      const next = change(seen)
      if (next !== undefined) writeFileSync(file, next)
      return code
    }
    return { calls, run }
  }

  test("writes the content to a temp .md file, passes the command's arguments, and removes the file", async () => {
    const { calls, run } = editing((t) => t.replace("two", "2"))
    expect(await editExternally("nvim -c 'set ft=markdown'", "one\n\ntwo", run)).toEqual({ status: "saved", text: "one\n\n2" })
    expect(calls[0]!.command).toBe("nvim")
    expect(calls[0]!.args.slice(0, -1)).toEqual(["-c", "'set", "ft=markdown'"])
    expect(calls[0]!.args.at(-1)).toEndWith(".md")
    expect(calls[0]!.seen).toBe("one\n\ntwo\n")
    expect(existsSync(calls[0]!.args.at(-1)!)).toBe(false)
  })

  test("an unchanged file, a non-zero exit or a failed start leave the text unchanged", async () => {
    expect(await editExternally("vi", "x", editing(() => undefined).run)).toEqual({ status: "unchanged" })
    expect(await editExternally("vi", "x", editing(() => "y", 1).run)).toEqual({ status: "failed", reason: "vi exited with code 1" })
    expect(await editExternally("nope", "x", async () => null)).toEqual({ status: "failed", reason: "could not start nope" })
  })

  test("names the temp file after the given name", async () => {
    const { calls, run } = editing(() => "{}")
    expect(await editExternally("vi", "", run, "out/data.json")).toEqual({ status: "saved", text: "{}" })
    expect(calls[0]!.args.at(-1)).toEndWith("/data.json")
  })

  test("the temp file is removed when the runner throws", async () => {
    let file = ""
    const run = async (_c: string, args: string[]) => {
      file = args.at(-1)!
      throw new Error("boom")
    }
    await expect(editExternally("vi", "x", run)).rejects.toThrow("boom")
    expect(existsSync(file)).toBe(false)
  })
})
