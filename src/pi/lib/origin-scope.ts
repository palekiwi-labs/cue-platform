/** `<org>/<repo>` from an origin URL or path, as cue derives its scopes. */
export function originScope(origin: string): string | null {
  let o = origin.trim().replace(/\/+$/, "").replace(/\.git$/, "")
  const colon = o.lastIndexOf(":")
  const scheme = o.indexOf("://")
  if (scheme >= 0) {
    const rest = o.slice(scheme + 3)
    const slash = rest.indexOf("/")
    if (slash < 0) return null
    o = rest.slice(slash + 1)
  } else if (colon >= 0) {
    o = o.slice(colon + 1)
  }
  const parts = o.split("/").filter((p) => p !== "" && p !== ".")
  if (parts.length < 2) return null
  return parts.slice(-2).join("/")
}
