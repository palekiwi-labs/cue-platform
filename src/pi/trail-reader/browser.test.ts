import { describe, expect, test } from "bun:test"
import { TrailBrowser } from "./browser"
import type { TrailCall } from "./calls"

const theme = {
  fg: (color: string, s: string) => `<${color}>${s}</>`,
  bg: (color: string, s: string) => `[${color}]${s}[/]`,
  bold: (s: string) => s,
}
const position = { index: 0, total: 1, latest: true }
const calls: TrailCall[] = [
  { id: "1", name: "bash", args: { command: "git status" }, isError: false, output: "clean" },
  { id: "2", name: "read", args: { path: "a.ts" }, isError: true, output: "missing" },
]

function render(selected = 0, highlighted: string[][] = []) {
  const highlight = (code: string, lang: string) => {
    highlighted.push([code, lang])
    return [`HL(${code})`]
  }
  return new TrailBrowser(theme, () => 20, position, calls, selected, false, highlight).render(80)
}

describe("TrailBrowser", () => {
  test("fills the screen without a border", () => {
    const lines = render()
    expect(lines).toHaveLength(20)
    expect(lines.some((l) => /[│┌└]/.test(l))).toBe(false)
  })

  test("colours tool names by group and marks failures in the error colour, without icons", () => {
    const lines = render()
    const bash = lines.find((l) => l.includes("git status") && l.includes("[selectedBg]"))!
    const read = lines.find((l) => l.includes("a.ts") && !l.includes("[selectedBg]"))!
    expect(bash).toContain("<syntaxKeyword>bash")
    expect(read).toContain("<syntaxFunction>read")
    expect(read).toContain("<error>a.ts</>")
    expect(lines.some((l) => /[✓✗]/.test(l))).toBe(false)
  })

  test("highlights bash commands in the detail pane", () => {
    const seen: string[][] = []
    expect(render(0, seen).some((l) => l.includes("HL(git status)"))).toBe(true)
    expect(seen).toEqual([["git status", "bash"]])
  })

  test("highlights a custom tool's arguments as JSON", () => {
    const seen: string[][] = []
    const custom: TrailCall = { id: "3", name: "cue-log", args: { title: "x" }, isError: false, output: "" }
    new TrailBrowser(theme, () => 20, position, [custom], 0, false, (code, lang) => {
      seen.push([code, lang])
      return [code]
    }).render(80)
    expect(seen).toEqual([[JSON.stringify({ title: "x" }, null, 2), "json"]])
  })

  test("does not highlight classic tools other than bash", () => {
    const seen: string[][] = []
    expect(render(1, seen).some((l) => l.includes("<error>missing</>"))).toBe(true)
    expect(seen).toEqual([])
  })

  test("pageDetail scrolls the detail pane by half its height", () => {
    const long: TrailCall = { id: "9", name: "read", args: { path: "x" }, isError: false, output: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") }
    const browser = new TrailBrowser(theme, () => 20, position, [long])
    const top = browser.render(80)
    expect(top.includes("line 6")).toBe(false)
    browser.pageDetail(1)
    const paged = browser.render(80)
    expect(paged.includes("line 6")).toBe(true)
    expect(paged.at(-1)).toContain("output 6-15/")
    browser.pageDetail(-1)
    expect(browser.render(80).includes("line 6")).toBe(false)
  })
})
