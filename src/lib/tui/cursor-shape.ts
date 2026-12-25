export const BAR_CURSOR = "\x1b[6 q"
export const BLOCK_CURSOR = "\x1b[2 q"
export const DEFAULT_CURSOR = "\x1b[0 q"

/** The part of pi-tui's TUI that cursor shaping needs. */
export interface CursorHost {
  terminal: { write(data: string): void }
  getShowHardwareCursor(): boolean
  setShowHardwareCursor(enabled: boolean): void
}

/**
 * Terminal cursor shape for one component: a thin bar while a text input
 * is editing (with the hardware cursor shown in place of the drawn one),
 * a steady block otherwise. Writes only when the state changes.
 */
export class CursorShape {
  private bar = false
  private hardwareBefore = false

  constructor(private host: CursorHost) {}

  get editing(): boolean {
    return this.bar
  }

  set(editing: boolean): void {
    if (editing === this.bar) return
    this.bar = editing
    if (editing) this.hardwareBefore = this.host.getShowHardwareCursor()
    this.host.setShowHardwareCursor(editing ? true : this.hardwareBefore)
    this.host.terminal.write(editing ? BAR_CURSOR : BLOCK_CURSOR)
  }

  /**
   * Leaves editing and restores the host's hardware-cursor setting. `exit`
   * is for leaving the terminal (process exit, pi shutdown): it restores
   * the terminal's default shape instead of the block.
   */
  release(exit = false): void {
    if (this.bar) this.host.setShowHardwareCursor(this.hardwareBefore)
    const wasBar = this.bar
    this.bar = false
    if (exit) this.host.terminal.write(DEFAULT_CURSOR)
    else if (wasBar) this.host.terminal.write(BLOCK_CURSOR)
  }
}
