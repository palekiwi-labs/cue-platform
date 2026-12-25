import { describe, expect, test } from "bun:test"
import { buildTree, splitTagged, type WireMessage } from "./model"

const lead: WireMessage = {
  role: "system",
  content: "You are pi.",
  sections: { skills: "<skills>\na\n</skills>", cwd: "<cwd>\n/x\n</cwd>" },
  toolsAdded: [{ name: "read", description: "Read a file", parameters: {} }],
}

describe("splitTagged", () => {
  test("splits top-level tag blocks and loose text", () => {
    const parts = splitTagged("hi\n<a>\nx\n</a>\n<b k=\"1\">\ny\n</b>")
    expect(parts.map((p) => p.name)).toEqual(["text", "a", "b"])
  })
})

describe("buildTree", () => {
  test("lists sections, tools and messages, marking patches and injections", () => {
    const messages: WireMessage[] = [
      lead,
      { role: "user", content: "<cue-context>\nbriefing\n</cue-context>" },
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "system", content: "", sections: { cwd: "<cwd>\n/y\n</cwd>" } },
      { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "toolCall", name: "read", arguments: { p: 1 } }] },
    ]
    const [system, tools, messagesNode] = buildTree({ at: 0, messages })
    expect(system!.children!.map((c) => c.label)).toEqual(["base prompt", "skills", "cwd (patched at #3)"])
    expect(system!.children![2]!.content).toBe("<cwd>\n/y\n</cwd>")
    expect(system!.children![2]!.marks).toEqual(["patched"])
    expect(tools!.label).toBe("tools (1)")
    const kids = messagesNode!.children!
    expect(kids.map((k) => k.label)).toEqual(["#1 user", "#2 user", "#3 system patch", "#4 assistant"])
    expect(kids[0]!.marks).toEqual(["injected"])
    expect(kids[1]!.marks).toBeUndefined()
    expect(kids[3]!.children!.map((c) => c.label)).toEqual(["text", "call read"])
  })

  test("marks changed sections and new messages against the previous request", () => {
    const prev = { at: 0, messages: [lead, { role: "user", content: "a" }] }
    const changed: WireMessage = { ...lead, sections: { ...lead.sections, cwd: "<cwd>\n/z\n</cwd>" } }
    const now = { at: 1, messages: [changed, { role: "user", content: "a" }, { role: "user", content: "b" }] }
    const [system, , messagesNode] = buildTree(now, prev)
    expect(system!.children!.find((c) => c.label === "cwd")!.marks).toEqual(["changed"])
    expect(messagesNode!.children!.map((c) => c.marks)).toEqual([undefined, ["new"]])
  })
})
