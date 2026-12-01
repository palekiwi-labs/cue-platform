import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerNatsTelemetry } from "./extension"
import { registerHandoverPublisher } from "./handover-events"
import { registerAgentMonitorCommand } from "./monitor-command"
import { registerSessionSubscriptions } from "./subscriptions"
import { registerTaskSetPublisher } from "./task-events"

export default function natsTelemetry(pi: ExtensionAPI): void {
  registerNatsTelemetry(pi)
  registerSessionSubscriptions(pi)
  registerTaskSetPublisher(pi)
  registerHandoverPublisher(pi)
  registerAgentMonitorCommand(pi)
}
