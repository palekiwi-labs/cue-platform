import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerThreadOrchestration } from "./extension"

export default function threadOrchestration(pi: ExtensionAPI): void {
  registerThreadOrchestration(pi)
}
