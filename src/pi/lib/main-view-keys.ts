import type { ExtensionContext } from "@earendil-works/pi-coding-agent"
import type { KeyId } from "@earendil-works/pi-tui"
import type { KeyGroup } from "../../lib/tui/keytable"

/** A normal-mode key of the main view, owned by the extension that registers it. */
export interface MainViewKey {
  key: KeyId
  label: string
  group: KeyGroup
  run: (ctx: ExtensionContext) => unknown
}

/** Keys the modal editor handles itself. */
export const RESERVED_KEYS: readonly string[] = ["i", "e", "q", "?"]

const REGISTRY = Symbol.for("cue-platform.main-view-keys")

type Store = typeof globalThis & { [REGISTRY]?: Map<string, MainViewKey> }

/** Shared across the package's extensions, which pi may load as separate module instances. */
export function mainViewKeys(): Map<string, MainViewKey> {
  const store = globalThis as Store
  return (store[REGISTRY] ??= new Map())
}

export function registerMainViewKey(entry: MainViewKey): void {
  if (RESERVED_KEYS.includes(entry.key)) throw new Error(`main view key ${entry.key} is reserved`)
  const taken = mainViewKeys().get(entry.key)
  if (taken && taken.label !== entry.label) {
    throw new Error(`main view key ${entry.key} is taken by "${taken.label}"`)
  }
  mainViewKeys().set(entry.key, entry)
}
