import { expect, test } from "bun:test"
import { saturationText } from "./saturation-color"

const theme = { fg: (c: string, s: string) => `<${c}>${s}`, bold: (s: string) => `<b>${s}` }

test("success below soft, warning past soft, bold error past hard", () => {
  expect(saturationText(theme, "nominal", "90k")).toBe("<success>90k")
  expect(saturationText(theme, "exceeded_soft", "120k")).toBe("<warning>120k")
  expect(saturationText(theme, "critical", "150k")).toBe("<b><error>150k")
})
