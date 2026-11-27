import { describe, expect, test } from "bun:test"
import { category, categoryCounts, commandText, summary, trailTurns } from "./calls"

const user = (id: string) => ({ type: "message", id, message: { role: "user", content: id } })
const call = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args })
const assistant = (...content: { type: string; text?: string }[]) => ({ type: "message", message: { role: "assistant", content } })
const result = (id: string, text: string, isError = false, durationMs?: number) => ({
  type: "message",
  message: { role: "toolResult", toolCallId: id, content: [{ type: "text", text }], isError, durationMs },
})

describe("trailTurns", () => {
  test("pairs calls with results per turn, in call order", () => {
    const turns = trailTurns([
      user("u1"),
      assistant({ type: "text", text: "hi" }, call("a", "bash", { command: "ls" }), call("b", "read", { path: "x" })),
      result("b", "file", false, 3),
      result("a", "out", true),
      user("u2"),
      assistant(call("c", "bash", { command: "pwd" })),
    ])
    expect(turns.map((t) => [t.key, t.latest])).toEqual([["u1", false], ["u2", true]])
    expect(turns[0]!.calls).toEqual([
      { id: "a", name: "bash", args: { command: "ls" }, output: "out", isError: true, durationMs: undefined },
      { id: "b", name: "read", args: { path: "x" }, output: "file", isError: false, durationMs: 3 },
    ])
    expect(turns[1]!.calls[0]!.output).toBeUndefined()
  })

  test("turns without calls stay in the list", () => {
    expect(trailTurns([user("u1"), assistant({ type: "text", text: "a" })])[0]!.calls).toEqual([])
  })
})

describe("commandText and summary", () => {
  test("a shell command or path stands for the call", () => {
    const c = { id: "a", name: "bash", args: { command: "git status\n  --short", timeout: 5 }, isError: false }
    expect(commandText(c)).toBe("git status\n  --short")
    expect(summary(c)).toBe("git status --short")
    expect(commandText({ ...c, name: "read", args: { path: "a.ts", limit: 3 } })).toBe("a.ts")
  })

  test("other calls fall back to their arguments", () => {
    const c = { id: "a", name: "cue-log", args: { title: "T", context: "x" }, isError: false }
    expect(commandText(c)).toBe('{\n  "title": "T",\n  "context": "x"\n}')
    expect(summary(c)).toBe("title=T context=x")
  })
})

describe("category", () => {
  const c = (name: string, args: object = {}) => ({ id: "a", name, args: args as Record<string, unknown>, isError: false })
  test("classifies tools and the first program of a shell command", () => {
    expect(category(c("bash", { command: "cd x && git push" }))).toBe("git")
    expect(category(c("bash", { command: "FOO=1 cue list" }))).toBe("cue")
    expect(category(c("bash", { command: "ls" }))).toBe("shell")
    expect(category(c("cue-log"))).toBe("cue")
    expect(category(c("edit"))).toBe("files")
    expect(category(c("delegate"))).toBe("delegate")
    expect(category(c("web_search"))).toBe("web_search")
  })

  test("counts are sorted by frequency", () => {
    expect(categoryCounts([c("read"), c("cue-log"), c("edit")])).toEqual([["files", 2], ["cue", 1]])
  })
})
