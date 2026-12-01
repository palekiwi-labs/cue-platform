import type { Theme } from "@earendil-works/pi-coding-agent"
import { mixColors } from "@earendil-works/pi-tui"
import type { SaturationLevel } from "./context-usage"

type SaturationTheme = Pick<Theme, "fg" | "bold" | "style" | "colors">

/** Share of `error` mixed into `warning` for the orange shown past the soft limit. */
export const ORANGE_MIX = 0.5

/** Token count text coloured by level: success, orange past soft, bold error past hard. */
export function saturationText(theme: SaturationTheme, level: SaturationLevel, text: string): string {
  if (level === "critical") return theme.bold(theme.fg("error", text))
  if (level === "exceeded_soft") {
    return theme.style(text, { fg: mixColors(theme.colors.warning, theme.colors.error, ORANGE_MIX) })
  }
  return theme.fg("success", text)
}
