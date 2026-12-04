import { describe, expect, test } from "bun:test"
import { commandText, groupCounts, summary, trailTurns } from "./calls"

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

describe("groupCounts", () => {
  const c = (name: string) => ({ id: "a", name, args: {}, isError: false })
  test("counts classic tools in order and the rest as other", () => {
    expect(groupCounts([c("cue-log"), c("read"), c("bash"), c("read"), c("delegate")])).toEqual([
      ["bash", 1],
      ["read", 2],
      ["other", 2],
    ])
  })
})
