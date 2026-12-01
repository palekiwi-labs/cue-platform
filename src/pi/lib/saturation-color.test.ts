import { describe, expect, test } from "bun:test"
import { mixColors, parseColor } from "@earendil-works/pi-tui"
import { ORANGE_MIX, saturationText } from "./saturation-color"

const warning = parseColor("#ffff00")
const error = parseColor("#ff0000")
const theme = {
  fg: (c: string, s: string) => `<${c}>${s}`,
  bold: (s: string) => `<b>${s}`,
  style: (s: string, o: { fg?: unknown }) => `<${JSON.stringify(o.fg)}>${s}`,
  colors: { warning, error },
} as never

describe("saturationText", () => {
  test("success below soft, bold error past hard", () => {
    expect(saturationText(theme, "nominal", "90k")).toBe("<success>90k")
    expect(saturationText(theme, "critical", "150k")).toBe("<b><error>150k")
  })

  test("orange between soft and hard, mixed from warning and error", () => {
    const orange = JSON.stringify(mixColors(warning, error, ORANGE_MIX))
    expect(saturationText(theme, "exceeded_soft", "120k")).toBe(`<${orange}>120k`)
  })
})
