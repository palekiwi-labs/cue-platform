import { connect, nanos, type NatsConnection } from "@nats-io/transport-node"
import {
  JetStreamApiCodes,
  JetStreamApiError,
  jetstream,
  jetstreamManager,
  StorageType,
  type JetStreamClient,
  type StreamConfig,
} from "@nats-io/jetstream"
import { Kvm, type KV } from "@nats-io/kv"
import { resolveNatsUrl } from "../nats/client"
import { THREAD_BUCKET, THREAD_SUBJECT_ROOT, TURN_STREAM } from "./schema"

export interface NatsSettings {
  url: string
  domain: string | undefined
}

/** NATS settings from the environment. Streams and KV live in JetStream domain `pale` on the host hub unless CUE_NATS_JS_DOMAIN says otherwise; an empty value means no domain. */
export function natsSettings(env: NodeJS.ProcessEnv = process.env): NatsSettings {
  const raw = env.CUE_NATS_JS_DOMAIN
  const domain = raw === undefined ? "pale" : raw.trim()
  return { url: resolveNatsUrl(env), domain: domain || undefined }
}

export interface Orchestration {
  nc: NatsConnection
  js: JetStreamClient
  kv: KV
  settings: NatsSettings
  close(): Promise<void>
}

function jsOpts(domain: string | undefined) {
  return domain ? { domain } : {}
}

export async function ensureTurnStream(nc: NatsConnection, domain: string | undefined): Promise<void> {
  const jsm = await jetstreamManager(nc, jsOpts(domain))
  const config: Partial<StreamConfig> & { name: string } = {
    name: TURN_STREAM,
    subjects: [`${THREAD_SUBJECT_ROOT}.>`],
    storage: StorageType.File,
    max_age: nanos(30 * 24 * 60 * 60 * 1_000),
    // Longer than any retry of a turn-ended publish, so a republished event is dropped.
    duplicate_window: nanos(10 * 60 * 1_000),
  }
  try {
    await jsm.streams.info(TURN_STREAM)
  } catch (error) {
    if (!(error instanceof JetStreamApiError) || error.code !== JetStreamApiCodes.StreamNotFound) throw error
    await jsm.streams.add(config)
    return
  }
  await jsm.streams.update(TURN_STREAM, config)
  // Consumers of the former per-project routing never expire on their own.
  for await (const consumer of jsm.consumers.list(TURN_STREAM)) {
    if (consumer.name.startsWith("coord_")) await jsm.consumers.delete(TURN_STREAM, consumer.name).catch(() => undefined)
  }
}

export async function openOrchestration(settings: NatsSettings = natsSettings(), name = "cue-threads"): Promise<Orchestration> {
  const nc = await connect({ servers: settings.url, name, timeout: 3_000 })
  try {
    await ensureTurnStream(nc, settings.domain)
    const js = jetstream(nc, jsOpts(settings.domain))
    const kv = await new Kvm(js).create(THREAD_BUCKET, { history: 5, storage: StorageType.File })
    return { nc, js, kv, settings, close: () => nc.close() }
  } catch (error) {
    await nc.close().catch(() => undefined)
    throw error
  }
}
