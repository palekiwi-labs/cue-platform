import { describe, expect, test } from "bun:test"
import { TrailGlance } from "./glance"

describe("TrailGlance", () => {
  test("only the selected call is drawn at full intensity", () => {
    const t = { fg: (_: unknown, s: string) => s, bold: (s: string) => s }
    const c = (command: string) => ({ id: command, name: "bash", args: { command }, isError: false, output: "" })
    const lines = new TrailGlance(t, () => 30, [c("one"), c("two")], { index: 0, total: 1, latest: true }).render(60)
    const one = lines.find((l) => l.includes("one"))!
    const two = lines.find((l) => l.includes("two"))!
    expect(one).toContain("\x1b[2m")
    expect(two).not.toContain("\x1b[2m")
    expect(two).toContain("› ")
  })
})
