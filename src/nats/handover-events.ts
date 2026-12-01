import { randomUUID } from "node:crypto"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { createNatsClient, type NatsClient, type NatsClientOptions } from "./client"
import { parseStoreEvent, type StoreEvent, storeSubject } from "./store-events"

/** Payload of the `cue:session-handover` pi event emitted by cue-handover. */
export interface SessionHandoverData {
  task: string
  handoff: string
  from: string
  to: string
  actor?: string
}

/**
 * Build the `session_handover` store event: the task's address on its
 * context's subject, the handing-over session as origin_session, the
 * successor as session_id, and the hand-off trace it was given.
 */
export function buildHandoverEvent(
  data: SessionHandoverData,
  now = new Date(),
  id: string = randomUUID(),
): StoreEvent {
  return {
    v: 1,
    event: "session_handover",
    event_id: id,
    address: data.task,
    occurred_at: now.toISOString(),
    context: data.task.split("/").slice(0, 3).join("/"),
    type: "task",
    title: null,
    origin_session: data.from,
    parent_event_id: null,
    root_event_id: id,
    depth: 0,
    session_id: data.to,
    handoff: data.handoff,
    ...(data.actor ? { actor: data.actor } : {}),
  }
}

/**
 * Publish `session_handover` events on the cue.evt.v1 subject family
 * over one fire-and-forget connection. Nothing is queued locally: the
 * handing-over agent already holds the tool result.
 */
export function registerHandoverPublisher(
  pi: ExtensionAPI,
  factory: (options: NatsClientOptions) => NatsClient = createNatsClient,
): void {
  const client = factory({ name: "pi session-handover publisher" })
  client.start()
  pi.events.on("cue:session-handover", (data: unknown) => {
    const built = buildHandoverEvent(data as SessionHandoverData)
    const event = parseStoreEvent(built, built.context)
    if (!event) return
    client.publish(storeSubject(event.context, "session_handover"), event)
  })
  pi.on("session_shutdown", () => void client.close())
}
