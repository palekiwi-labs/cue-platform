import { describe, expect, test } from "bun:test"
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent"
import { TUI_KEYBINDINGS, KeybindingsManager } from "@earendil-works/pi-tui"
import { BAR_CURSOR, BLOCK_CURSOR } from "../../lib/tui/cursor-shape"
import { fuzzySelect } from "./fuzzy-select"

function harness() {
  const written: string[] = []
  let hardware = false
  let component: { render(w: number): string[]; handleInput(d: string): void } | undefined
  const tui = {
    requestRender() {},
    terminal: { write: (d: string) => written.push(d) },
    getShowHardwareCursor: () => hardware,
    setShowHardwareCursor: (on: boolean) => { hardware = on },
  }
  const theme = { fg: (_: string, s: string) => s, bold: (s: string) => s }
  const kb = new KeybindingsManager(TUI_KEYBINDINGS)
  const ui = {
    custom: (factory: any) => new Promise((resolve) => { component = factory(tui, theme, kb, resolve) }),
  } as unknown as ExtensionUIContext
  return { ui, written, hardware: () => hardware, component: () => component! }
}

describe("fuzzySelect cursor", () => {
  for (const [name, key] of [["submit", "\r"], ["cancel", "\x1b"]] as const) {
    test(`bar while open, block and setting restored on ${name}`, async () => {
      const h = harness()
      const result = fuzzySelect(h.ui, "Pick", ["one", "two"])
      h.component().render(60)
      expect(h.written).toEqual([BAR_CURSOR])
      expect(h.hardware()).toBe(true)
      h.component().handleInput(key)
      await result
      expect(h.written).toEqual([BAR_CURSOR, BLOCK_CURSOR])
      expect(h.hardware()).toBe(false)
    })
  }
})
