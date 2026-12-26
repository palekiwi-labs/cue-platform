import type { Consumer } from "@nats-io/jetstream"
import type { Orchestration } from "./infra"
import { TURN_STREAM, turnSubject } from "./schema"

export function turnConsumer(orch: Pick<Orchestration, "js">, role: string, threadId: string): Promise<Consumer> {
  return orch.js.consumers.get(TURN_STREAM, { filter_subjects: [turnSubject(role, threadId)] })
}
