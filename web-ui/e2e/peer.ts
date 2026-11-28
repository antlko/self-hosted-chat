/// <reference types="node" />
/** A headless Node client built on the real engine, used to seed large histories quickly (one peer per socket: server limit is 30 frames/s). */
import WebSocket from 'ws';
import { Engine, ManualEnv, MemoryStore, type FetchLike, type WebSocketFactory, type WebSocketLike } from '../src/engine';
export interface Peer {
  engine: Engine;
  stop(): Promise<void>;
}

export async function makePeer(origin: string): Promise<Peer> {
  let cookie = '';
  const fetchLike: FetchLike = async (url, init) => {
    const headers: Record<string, string> = { ...(init?.headers ?? {}), Origin: origin };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(url, { method: init?.method, headers, body: init?.body, signal: init?.signal });
    for (const sc of res.headers.getSetCookie()) {
      const kv = sc.split(';')[0]!;
      if (kv.startsWith('sid=')) cookie = kv;
    }
    return { ok: res.ok, status: res.status, text: () => res.text() };
  };
  const webSocket: WebSocketFactory = (url) => new WebSocket(url, { headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } }) as unknown as WebSocketLike;
  const engine = await Engine.create({
    store: new MemoryStore(),
    baseUrl: origin,
    origin,
    fetch: fetchLike,
    webSocket,
    env: new ManualEnv(),
    allowUnlockedSingleTab: true,
    lockIterations: 1000,
    minIterations: 1000,
    storage: null,
    sendRatePerSec: 29,
    highWater: { get: () => undefined, set: () => undefined },
  });
  return { engine, stop: () => engine.stop() };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function until<T>(what: string, fn: () => T | false | undefined | Promise<T | false | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(50);
  }
}
