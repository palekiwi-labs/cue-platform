interface BackdropTui {
  terminal: { rows: number }
  showOverlay(component: unknown, options: unknown): { hide(): void }
}

let pending: { hide(): void } | undefined

/**
 * Show a blank full-screen backdrop under a view. A backdrop kept by the
 * previous view with `releaseBackdrop(_, true)` is hidden only after the new
 * one is up, so switching views never reveals the conversation.
 */
export function showBackdrop(tui: BackdropTui): { hide(): void } {
  const handle = tui.showOverlay(
    { render: (width: number) => Array(tui.terminal.rows).fill(" ".repeat(width)), invalidate: () => {} },
    { anchor: "top-left", width: "100%", maxHeight: "100%", nonCapturing: true },
  )
  dropBackdrop()
  return handle
}

/** Hide `handle`, or keep it up for the next view when `keep` is set. */
export function releaseBackdrop(handle: { hide(): void }, keep: boolean): void {
  if (!keep) return handle.hide()
  dropBackdrop()
  pending = handle
}

/** Hide a backdrop kept for a view that did not open. */
export function dropBackdrop(): void {
  pending?.hide()
  pending = undefined
}
