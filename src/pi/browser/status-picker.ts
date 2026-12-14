import { type Component, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { STATUSES } from "../lib/mutations"
import { STATUS_COLORS } from "../task-reader/tasks"

const CURRENT_MARK = "✓"
const FOOTER = "j/k status • enter set • esc cancel"

interface PickerTheme {
  fg(color: any, text: string): string
  bg(color: any, text: string): string
  bold(text: string): string
}

/** Width of the boxed picker for an artifact name. */
export function statusPickerWidth(name: string): number {
  return Math.max(visibleWidth(name) + 6, visibleWidth(FOOTER) + 4, 24)
}

/** Boxed status list over the browser, starting on the current status. */
export class StatusPicker implements Component {
  private at: number

  constructor(
    private theme: PickerTheme,
    private name: string,
    private current: string,
    private finish: (status: string | undefined) => void,
  ) {
    this.at = Math.max(0, STATUSES.indexOf(current as (typeof STATUSES)[number]))
  }

  invalidate(): void {}

  handleInput(data: string): void {
    if (matchesKey(data, "up") || data === "k") this.at = Math.max(0, this.at - 1)
    else if (matchesKey(data, "down") || data === "j") this.at = Math.min(STATUSES.length - 1, this.at + 1)
    else if (matchesKey(data, "enter")) this.finish(STATUSES[this.at])
    else if (matchesKey(data, "escape") || data === "q") this.finish(undefined)
  }

  render(width: number): string[] {
    const t = this.theme
    const inner = Math.max(1, width - 4)
    const border = (s: string) => t.fg("border", s)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│ ") + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + border(" │")
    }
    const lines = STATUSES.map((status, i) => {
      const mark = status === this.current ? t.fg("dim", ` ${CURRENT_MARK}`) : ""
      const line = `${t.fg(STATUS_COLORS[status] ?? "muted", status)}${mark}`
      return i === this.at ? t.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line
    })
    const head = ` ${this.name} `
    const foot = ` ${FOOTER} `
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...lines.map(row), bottom].map((l) => truncateToWidth(l, width))
  }
}
