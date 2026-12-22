import { type Component, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"
import { type PickedField, PRIORITIES, STATUSES } from "../lib/mutations"
import { PRIORITY_COLORS, STATUS_COLORS } from "../task-reader/tasks"

const CURRENT_MARK = "✓"

const FIELDS: Record<PickedField, { choices: readonly string[]; colors: Record<string, string>; footer: string }> = {
  status: { choices: STATUSES, colors: STATUS_COLORS, footer: "j/k status • enter set • esc cancel" },
  priority: { choices: PRIORITIES, colors: PRIORITY_COLORS, footer: "j/k priority • enter set • esc cancel" },
}

interface PickerTheme {
  fg(color: any, text: string): string
  bg(color: any, text: string): string
  bold(text: string): string
}

/** Width of the boxed picker for an artifact name. */
export function statusPickerWidth(name: string): number {
  return Math.max(visibleWidth(name) + 6, visibleWidth(FIELDS.status.footer) + 4, 24)
}

/** Width of the boxed picker for a field and artifact name. */
export function fieldPickerWidth(field: PickedField, name: string): number {
  return Math.max(visibleWidth(name) + 6, visibleWidth(FIELDS[field].footer) + 4, 24)
}

/** Boxed list of a field's values over the browser, starting on the current one. */
export class FieldPicker implements Component {
  private at: number

  constructor(
    private theme: PickerTheme,
    private field: PickedField,
    private name: string,
    private current: string,
    private finish: (value: string | undefined) => void,
  ) {
    this.at = Math.max(0, FIELDS[field].choices.indexOf(current))
  }

  invalidate(): void {}

  handleInput(data: string): void {
    const { choices } = FIELDS[this.field]
    if (matchesKey(data, "up") || data === "k") this.at = Math.max(0, this.at - 1)
    else if (matchesKey(data, "down") || data === "j") this.at = Math.min(choices.length - 1, this.at + 1)
    else if (matchesKey(data, "enter")) this.finish(choices[this.at])
    else if (matchesKey(data, "escape") || data === "q") this.finish(undefined)
  }

  render(width: number): string[] {
    const t = this.theme
    const { choices, colors, footer } = FIELDS[this.field]
    const inner = Math.max(1, width - 4)
    const border = (s: string) => t.fg("border", s)
    const row = (s: string) => {
      const cut = truncateToWidth(s, inner, "…")
      return border("│ ") + cut + " ".repeat(Math.max(0, inner - visibleWidth(cut))) + border(" │")
    }
    const lines = choices.map((value, i) => {
      const mark = value === this.current ? t.fg("dim", ` ${CURRENT_MARK}`) : ""
      const line = `${t.fg(colors[value] ?? "muted", value)}${mark}`
      return i === this.at ? t.bg("selectedBg", line + " ".repeat(Math.max(0, inner - visibleWidth(line)))) : line
    })
    const head = ` ${this.name} `
    const foot = ` ${footer} `
    const top = border("╭─") + t.fg("accent", t.bold(head)) + border("─".repeat(Math.max(0, width - 3 - visibleWidth(head))) + "╮")
    const bottom = border("╰" + "─".repeat(Math.max(0, width - 3 - visibleWidth(foot)))) + t.fg("dim", foot) + border("─╯")
    return [top, ...lines.map(row), bottom].map((l) => truncateToWidth(l, width))
  }
}
