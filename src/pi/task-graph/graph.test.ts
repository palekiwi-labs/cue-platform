import { describe, expect, test } from "bun:test"
import { parseList, type StoreArtifact, taskGraph } from "./graph"

const C = "o/r/ctx"
const art = (address: string, frontmatter: Record<string, unknown> = {}): StoreArtifact => {
  const parts = address.split("/")
  return { address, type: parts[3]!, name: parts.slice(4).join("/").replace(/\.md$/, ""), frontmatter }
}

describe("parseList", () => {
  test("addresses rows by stripping the store root", () => {
    const out = JSON.stringify([
      { path: "/s/o/r/ctx/task/a.md", type: "task", frontmatter: { metadata: { status: "open" } } },
      { path: "/elsewhere/x.md", type: "task" },
    ])
    expect(parseList(out, "/s/")).toEqual([{ address: "o/r/ctx/task/a.md", type: "task", name: "a", frontmatter: { metadata: { status: "open" } } }])
  })
})

describe("taskGraph", () => {
  const task = art(`${C}/task/main.md`, { refs: [`${C}/note/n.md`, "o/r/other", `${C}/task/gone.md`] })
  const artifacts = [
    task,
    art(`${C}/note/n.md`),
    art(`${C}/task/sub.md`, { parent: task.address, metadata: { status: "open" } }),
    art(`${C}/plan/p.md`, { parent: task.address, metadata: { status: "complete" } }),
    art(`${C}/trace/handoff-main.md`, { parent: task.address }),
    art("o/r/other/note/about.md", { refs: [task.address] }),
    art(`${C}/plan/unrelated.md`, { parent: `${C}/task/x.md` }),
  ]

  test("collects incoming and outgoing links", () => {
    const g = taskGraph(task, artifacts)
    expect(g.parent.address).toBe(C)
    expect(g.implicitParent).toBe(true)
    expect(g.children.map((l) => l.name)).toEqual(["sub"])
    expect(g.plans.map((l) => [l.name, l.status])).toEqual([["p", "complete"]])
    expect(g.handoffs.map((l) => l.name)).toEqual(["handoff-main"])
    expect(g.referencedBy.map((l) => l.address)).toEqual(["o/r/other/note/about.md"])
    expect(g.refs.map((l) => [l.type, l.name, l.known])).toEqual([
      ["note", "n", true],
      ["context", "other", true],
      ["task", "gone", false],
    ])
  })

  test("a declared parent is used as is", () => {
    const g = taskGraph(artifacts[2]!, artifacts)
    expect(g.parent.address).toBe(task.address)
    expect(g.implicitParent).toBe(false)
  })
})
