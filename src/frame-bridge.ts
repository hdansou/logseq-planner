// N87: the messages between a Planner frame on a page and Planner's main frame. Both are pages of the plugin's own origin,
// so they share a `BroadcastChannel`; only the main frame has the SDK. A frame asks (`call`), the main frame answers from
// its handlers; the main frame also tells every frame about events (`broadcast`: the graph changed, the theme changed).
// Every message carries the token of the main frame's load, so a frame left from an earlier load gets no answer.

/** The part of `BroadcastChannel` the bridge uses (tests pass an in-memory one). */
export interface Port {
  postMessage(data: unknown): void;
  addEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
  removeEventListener(type: "message", cb: (e: { data: unknown }) => void): void;
}

type Msg =
  | { t: string; kind: "req"; id: string; op: string; args: unknown[] }
  | { t: string; kind: "res"; id: string; ok: true; value: unknown }
  | { t: string; kind: "res"; id: string; ok: false; error: string }
  | { t: string; kind: "evt"; event: string; payload: unknown };

const isMsg = (d: unknown, token: string): d is Msg => typeof d === "object" && d !== null && (d as Msg).t === token;

export type Handlers = Record<string, (...args: never[]) => unknown>;

/** The main frame's side: answers each request from `handlers`; `broadcast` tells every frame. */
export function serveBridge(port: Port, token: string, handlers: Handlers) {
  const reply = (m: Msg) => port.postMessage(m);
  const onMessage = (e: { data: unknown }) => {
    const m = e.data;
    if (!isMsg(m, token) || m.kind !== "req") return;
    const fn = Object.prototype.hasOwnProperty.call(handlers, m.op) ? handlers[m.op] : undefined;
    if (!fn) return reply({ t: token, kind: "res", id: m.id, ok: false, error: `Planner frame: unknown request ${m.op}` });
    Promise.resolve()
      .then(() => (fn as (...a: unknown[]) => unknown)(...m.args))
      .then((value) => reply({ t: token, kind: "res", id: m.id, ok: true, value: value === undefined ? null : value }),
        (err: unknown) => reply({ t: token, kind: "res", id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
  };
  port.addEventListener("message", onMessage);
  return {
    broadcast: (event: string, payload: unknown = null) => port.postMessage({ t: token, kind: "evt", event, payload } satisfies Msg),
    stop: () => port.removeEventListener("message", onMessage),
  };
}

let clients = 0;

/** A frame's side: `call` asks the main frame (rejects after `timeoutMs` without an answer); `on` listens to its events. */
export function bridgeClient(port: Port, token: string, timeoutMs = 20_000) {
  const prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${clients++}`;
  let next = 0;
  const pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const onMessage = (e: { data: unknown }) => {
    const m = e.data;
    if (!isMsg(m, token)) return;
    if (m.kind === "evt") return listeners.get(m.event)?.forEach((cb) => cb(m.payload));
    if (m.kind !== "res") return;
    const p = pending.get(m.id);
    if (!p) return; // another frame's answer
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.value);
    else p.reject(new Error(m.error));
  };
  port.addEventListener("message", onMessage);
  return {
    call<T = unknown>(op: string, ...args: unknown[]): Promise<T> {
      const id = `${prefix}-${next++}`;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Planner is not answering. Reload the page; if this stays, restart Logseq."));
        }, timeoutMs);
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        port.postMessage({ t: token, kind: "req", id, op, args } satisfies Msg);
      });
    },
    on(event: string, cb: (payload: unknown) => void): () => void {
      const set = listeners.get(event) ?? listeners.set(event, new Set()).get(event)!;
      set.add(cb);
      return () => void set.delete(cb);
    },
    stop() {
      port.removeEventListener("message", onMessage);
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
    },
  };
}

export type BridgeClient = ReturnType<typeof bridgeClient>;
