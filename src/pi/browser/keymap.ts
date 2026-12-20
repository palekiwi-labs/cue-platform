import type { Binding as KeyBinding } from "../../lib/tui/keytable"
import type { MenuSection } from "./action-menu"

export * from "../../lib/tui/keytable"
export type Binding = KeyBinding<MenuSection>
