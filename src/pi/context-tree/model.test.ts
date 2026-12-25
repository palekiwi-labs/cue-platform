import { describe, expect, test } from "bun:test"
import { buildTree, calibrate, renderedPrompt, scaleTree, splitTagged, tokens, type WireMessage } from "./model"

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
    expect(tools!.children!.map((c) => c.label)).toEqual(["read"])
    const kids = messagesNode!.children!
    expect(kids.map((k) => k.label)).toEqual(["#1", "#2", "#3", "#4"])
    expect(kids[0]!.marks).toEqual(["injected"])
    expect(kids[1]!.marks).toBeUndefined()
    expect(kids.map((k) => k.kind)).toEqual(["user", "user", "patch", "assistant"])
    expect(kids[3]!.children!.map((c) => c.label)).toEqual(["text", "read"])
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

describe("thinking", () => {
  test("leaves thinking of past turns uncounted, keeps the current turn's", () => {
    const think = (t: string): WireMessage => ({ role: "assistant", content: [{ type: "thinking", thinking: t }, { type: "text", text: "ok" }] })
    const messages: WireMessage[] = [lead, { role: "user", content: "a" }, think("old reasoning"), { role: "user", content: "b" }, think("new reasoning")]
    const [, , messagesNode] = buildTree({ at: 0, messages })
    const [past, current] = [messagesNode!.children![1]!, messagesNode!.children![3]!]
    expect(past.children![0]!.counted).toBe(false)
    expect(past.tokens).toBe(tokens("ok"))
    expect(current.children![0]!.counted).toBeUndefined()
    expect(current.tokens).toBe(tokens("new reasoning") + tokens("ok"))
  })
})

describe("declaration after injected messages", () => {
  test("treats the first system message as the declaration, not a patch", () => {
    const messages: WireMessage[] = [
      { role: "user", content: "<cue-context>\nbriefing\n</cue-context>" },
      { role: "user", content: "hello" },
      lead,
    ]
    const [system, , messagesNode] = buildTree({ at: 0, messages })
    expect(system!.children!.map((c) => c.label)).toEqual(["base prompt", "skills", "cwd"])
    expect(messagesNode!.children!.map((c) => c.label)).toEqual(["#0", "#1"])
    const rendered = renderedPrompt(messages)
    const [withPrompt] = buildTree({ at: 0, messages }, undefined, { prompt: { rendered, effective: rendered } })
    expect(withPrompt!.children!.map((c) => c.label)).toEqual(["base prompt", "skills", "cwd"])
  })
})

describe("turn additions", () => {
  test("shows prompt text appended for the turn as an injected section", () => {
    const messages = [lead]
    const rendered = renderedPrompt(messages)
    const effective = `${rendered}\n\n<cue-session-state>\nactive task: none\n</cue-session-state>`
    const [system] = buildTree({ at: 0, messages }, undefined, { prompt: { rendered, effective } })
    const added = system!.children!.at(-1)!
    expect(added.label).toBe("turn additions")
    expect(added.marks).toEqual(["injected"])
    expect(added.content).toBe("<cue-session-state>\nactive task: none\n</cue-session-state>")
  })
})

describe("calibrate", () => {
  const reply = (model: string, output: number, reasoning: number): WireMessage => ({
    role: "assistant",
    model,
    usage: { output, reasoning },
    content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "hello world" }],
  })

  test("compares provider output, minus reasoning, with local counts of visible text", () => {
    const local = tokens("hello world")
    const cal = calibrate([reply("a", 10 + local * 2, 10), reply("b", 99, 0)], "a")
    expect(cal).toEqual({ ratio: 2, replies: 1 })
  })

  test("returns undefined without usable replies", () => {
    expect(calibrate([{ role: "user", content: "x" }])).toBeUndefined()
  })

  test("scaleTree scales every node", () => {
    const [node] = scaleTree([{ kind: "group", label: "g", tokens: 10, children: [{ kind: "text", label: "t", tokens: 4 }] }], 1.5)
    expect(node!.tokens).toBe(15)
    expect(node!.children![0]!.tokens).toBe(6)
  })
})

describe("uncounted groups", () => {
  test("name the section holding a context file or skill", () => {
    const messages: WireMessage[] = [{
      role: "system",
      content: "",
      sections: { project_context: "<project_context>\nRULES TEXT\n</project_context>", skills: "<skills>\n/s/a/SKILL.md\n</skills>" },
    }]
    const tree = buildTree({ at: 0, messages }, undefined, {
      contextFiles: [{ path: "/AGENTS.md", content: "RULES TEXT" }],
      skills: [{ name: "a", filePath: "/s/a/SKILL.md" }, { name: "b", filePath: "/s/b/SKILL.md" }],
    })
    const files = tree.find((n) => n.label === "context files")!
    const skills = tree.find((n) => n.label === "skills")!
    expect(files.within).toBe("in project_context")
    expect(skills.children!.map((c) => c.within)).toEqual(["in skills", "not found in prompt"])
    expect(skills.within).toBe("in skills, not found in prompt")
  })
})
