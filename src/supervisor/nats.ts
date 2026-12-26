import { connect, type NatsConnection } from "@nats-io/transport-node";
import { setTimeout as sleep } from "node:timers/promises";
import { jetstream } from "@nats-io/jetstream";
import { Kvm, type KV } from "@nats-io/kv";
import { API_PREFIX, HEARTBEAT_BUCKET, HEARTBEAT_KEY, HEARTBEAT_TTL_MS, apiReply } from "./api";
import type { LaunchEnvironment } from "./run";
import { ensureEventStream, publishFinished } from "./events";

// The daemon outlives NATS outages: it retries the first connection until stopped and reconnects without limit.
async function connectUntilAborted(servers: string, signal: AbortSignal): Promise<NatsConnection | null> {
  while (!signal.aborted) {
    try {
      return await connect({ servers, name: "cue-supervisor", timeout: 2_000, maxReconnectAttempts: -1, reconnectTimeWait: 1_000 });
    } catch {
      await sleep(1_000, undefined, { signal }).catch(() => undefined);
    }
  }
  return null;
}

export async function serveNats(env: LaunchEnvironment, signal: AbortSignal): Promise<void> {
  const nc = await connectUntilAborted(env.env.CUE_NATS_URL?.trim() || "nats://127.0.0.1:4222", signal);
  if (nc === null) return;
  let timer: ReturnType<typeof setInterval> | undefined;
  let publishTimer: ReturnType<typeof setInterval> | undefined;
  const close = () => { void nc.close(); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const domain = env.env.CUE_NATS_JS_DOMAIN === undefined ? "pale" : env.env.CUE_NATS_JS_DOMAIN.trim();
    const js = jetstream(nc, domain ? { domain } : {});
    const kvm = new Kvm(js);
    let kv: KV | undefined;
    let beating = false;
    const beat = async () => {
      if (beating) return;
      beating = true;
      try {
        kv ??= await kvm.create(HEARTBEAT_BUCKET, { history: 1, ttl: HEARTBEAT_TTL_MS });
        await kv.put(HEARTBEAT_KEY, JSON.stringify({ v: 1, updatedAt: Date.now(), api: API_PREFIX }));
      } catch (error) {
        // Drop the bucket handle so the next beat reopens it.
        kv = undefined;
        console.error(JSON.stringify({ heartbeat: "failed", error: (error as Error).message }));
      } finally {
        beating = false;
      }
    };
    let streamReady = false;
    let publishing = false;
    const publish = async () => {
      if (publishing) return;
      publishing = true;
      try {
        if (!streamReady) {
          await ensureEventStream(nc, domain);
          streamReady = true;
        }
        // A failed publish may mean the stream was removed; ensure it again next pass.
        if (await publishFinished(env.root, js) > 0) streamReady = false;
      } catch (error) {
        streamReady = false;
        console.error(JSON.stringify({ events: "failed", error: (error as Error).message }));
      } finally {
        publishing = false;
      }
    };
    const sub = nc.subscribe(`${API_PREFIX}.*`);
    await nc.flush();
    await beat();
    timer = setInterval(() => { void beat(); }, 5_000);
    void publish();
    publishTimer = setInterval(() => { void publish(); }, 5_000);
    if (signal.aborted) close();
    for await (const msg of sub) {
      if (!msg.reply) continue;
      let reply: unknown;
      try {
        reply = apiReply(msg.subject.slice(API_PREFIX.length + 1), msg.json(), env);
      } catch {
        reply = { ok: false, error: { code: "invalid_request", message: "invalid JSON" } };
      }
      const encoded = JSON.stringify(reply);
      msg.respond(Buffer.byteLength(encoded) <= (nc.info?.max_payload ?? 1_048_576) ? encoded :
        JSON.stringify({ ok: false, error: { code: "response_too_large", message: "result exceeds NATS max_payload; read authoritative run files" } }));
    }
    if (!signal.aborted) throw new Error("supervisor NATS connection closed");
  } finally {
    if (timer) clearInterval(timer);
    if (publishTimer) clearInterval(publishTimer);
    signal.removeEventListener("abort", close);
    await nc.close();
  }
}
