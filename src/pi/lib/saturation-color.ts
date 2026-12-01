import type { Theme } from "@earendil-works/pi-coding-agent"
import type { SaturationLevel } from "./context-usage"

/** Token count text coloured by level: success, warning past soft, bold error past hard. */
export function saturationText(theme: Pick<Theme, "fg" | "bold">, level: SaturationLevel, text: string): string {
  if (level === "critical") return theme.bold(theme.fg("error", text))
  if (level === "exceeded_soft") return theme.fg("warning", text)
  return theme.fg("success", text)
}
