/** The metadata map of a cue frontmatter object or JSON row, or an empty one. */
export function metadataOf(row: unknown): Record<string, unknown> {
  const m = (row as { metadata?: unknown } | null | undefined)?.metadata
  return m !== null && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, unknown>) : {}
}

/** A non-empty string metadata value of a frontmatter object or JSON row. */
export function meta(row: unknown, key: string): string | undefined {
  const v = metadataOf(row)[key]
  return typeof v === "string" && v !== "" ? v : undefined
}

/** `cue add` flags for the metadata a new artifact of `type` starts with; cue sets none. */
export function defaultMetadataFlags(type: string): string[] {
  if (type === "task") return ["-f", "status=open", "-f", "priority=normal"]
  if (type === "plan" || type === "note") return ["-f", "status=open"]
  return []
}
