import { connect } from "@nats-io/transport-node";
import { jetstream } from "@nats-io/jetstream";
import { Kvm, type KV } from "@nats-io/kv";
import { API_PREFIX, HEARTBEAT_BUCKET, HEARTBEAT_KEY, HEARTBEAT_TTL_MS, apiReply } from "./api";
import type { LaunchEnvironment } from "./run";

export async function serveNats(env: LaunchEnvironment, signal: AbortSignal): Promise<void> {
  // The daemon outlives NATS outages: wait for the first connection and reconnect without limit.
  const connecting = connect({
    servers: env.env.CUE_NATS_URL?.trim() || "nats://127.0.0.1:4222",
    name: "cue-supervisor",
    timeout: 2_000,
    waitOnFirstConnect: true,
    maxReconnectAttempts: -1,
    reconnectTimeWait: 1_000,
  });
  let resolveAborted: (value: null) => void = () => {};
  const aborted = new Promise<null>((resolve) => { resolveAborted = resolve; });
  const onAbort = () => resolveAborted(null);
  if (signal.aborted) onAbort();
  signal.addEventListener("abort", onAbort, { once: true });
  const nc = await Promise.race([connecting, aborted]);
  signal.removeEventListener("abort", onAbort);
  if (nc === null) {
    // Aborted while connecting: close the connection once it is established.
    void connecting.then((late) => late.close(), () => undefined);
    return;
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  const close = () => { void nc.close(); };
  signal.addEventListener("abort", close, { once: true });
  try {
    const domain = env.env.CUE_NATS_JS_DOMAIN === undefined ? "pale" : env.env.CUE_NATS_JS_DOMAIN.trim();
    const kvm = new Kvm(jetstream(nc, domain ? { domain } : {}));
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
    const sub = nc.subscribe(`${API_PREFIX}.*`);
    await nc.flush();
    await beat();
    timer = setInterval(() => { void beat(); }, 5_000);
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
    signal.removeEventListener("abort", close);
    await nc.close();
  }
}
