/**
 * Selection and viewport arithmetic shared by every list view. Pure: no
 * terminal or pi imports, so station and the pi extensions can both use it.
 */

/**
 * Selection after moving by `delta`. Single steps may wrap; larger moves
 * clamp, and an infinite delta jumps to an end.
 */
export function moveIndex(selected: number, count: number, delta: number, wrap = false): number {
  if (count <= 0) return 0
  if (wrap) return (((selected + delta) % count) + count) % count
  return Math.max(0, Math.min(count - 1, selected + delta))
}

/** Window of `size` rows over `total`, keeping `selected` in the middle where possible. */
export function centeredWindow(total: number, selected: number, size: number): [number, number] {
  const start = Math.max(0, Math.min(selected - Math.floor(size / 2), total - size))
  return [start, Math.min(total, start + size)]
}

/** Index of the row with the given id, else the old position clamped to the rows. */
export function restoreIndex<T>(rows: T[], idOf: (row: T) => string, id: string | undefined, previous: number): number {
  if (rows.length === 0) return 0
  if (id !== undefined) {
    const at = rows.findIndex((r) => idOf(r) === id)
    if (at >= 0) return at
  }
  return Math.max(0, Math.min(rows.length - 1, previous))
}

export class ListCursor {
  selected = 0
  count = 0
  height = 10

  setCount(count: number): void {
    this.count = count
    this.selected = count === 0 ? 0 : Math.min(this.selected, count - 1)
  }

  move(delta: number, wrap = false): void {
    this.selected = moveIndex(this.selected, this.count, delta, wrap)
  }

  page(direction: 1 | -1): void {
    this.move(direction * Math.max(1, this.height - 1))
  }

  window(): [number, number] {
    return centeredWindow(this.count, this.selected, this.height)
  }
}
