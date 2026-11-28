/** Small dependency-free helpers shared by the engine layers (ids, locks, emitter, timers). */
import { type Bytes, fromBase64Url, fromHex, randomBytes, toBase64Url, toHex } from '../crypto';

export const b64 = (b: Uint8Array): string => toBase64Url(b);
export const unb64 = (s: string): Bytes => fromBase64Url(s);
export const hex = (b: Uint8Array): string => toHex(b);
export const unhex = (s: string): Bytes => fromHex(s);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

/** Lower-case UUID text -> 16 raw bytes (the form the crypto layer uses). */
export function uuidToBytes(s: string): Bytes {
  if (!isUuid(s)) throw new TypeError('not a lower-case uuid');
  return fromHex(s.replace(/-/g, ''));
}

export function bytesToUuid(b: Uint8Array): string {
  const h = toHex(b);
  if (h.length !== 32) throw new TypeError('uuid needs 16 bytes');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Random v4 UUID (lower-case text). */
export function newUuid(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return bytesToUuid(b);
}

/** Promise mutex: tasks run strictly one after another, errors do not poison the queue. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  idle(): Promise<void> {
    return this.tail.then(() => undefined);
  }
  run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.tail.then(fn, fn);
    this.tail = r.catch(() => undefined);
    return r;
  }
}

/** One mutex per key (e.g. per chat). Idle mutexes are dropped so the map cannot grow without bound. */
export class KeyedMutex {
  private readonly m = new Map<string, { mu: Mutex; n: number }>();
  /** Resolves when no task is running or queued under any key. */
  async drain(): Promise<void> {
    for (;;) {
      const es = [...this.m.values()];
      if (!es.length) return;
      await Promise.all(es.map((e) => e.mu.idle()));
      await Promise.resolve();
    }
  }
  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let e = this.m.get(key);
    if (!e) this.m.set(key, (e = { mu: new Mutex(), n: 0 }));
    e.n++;
    try {
      return await e.mu.run(fn);
    } finally {
      if (--e.n === 0) this.m.delete(key);
    }
  }
}

export type Unsubscribe = () => void;

/** Minimal typed event emitter. Listener exceptions are swallowed (UI bugs must not break the engine). */
export class Emitter<M extends object> {
  private readonly ls = new Map<keyof M, Set<(p: never) => void>>();
  private readonly any = new Set<(type: keyof M, p: M[keyof M]) => void>();

  on<K extends keyof M>(type: K, cb: (p: M[K]) => void): Unsubscribe {
    let s = this.ls.get(type);
    if (!s) this.ls.set(type, (s = new Set()));
    s.add(cb as (p: never) => void);
    return () => s.delete(cb as (p: never) => void);
  }

  /** Receives every event. */
  onAny(cb: (type: keyof M, p: M[keyof M]) => void): Unsubscribe {
    this.any.add(cb);
    return () => this.any.delete(cb);
  }

  emit<K extends keyof M>(type: K, payload: M[K]): void {
    for (const cb of [...(this.ls.get(type) ?? [])]) {
      try {
        (cb as (p: M[K]) => void)(payload);
      } catch {
        /* listener errors are not the engine's problem */
      }
    }
    for (const cb of [...this.any]) {
      try {
        cb(type, payload);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Injectable timers so tests can run deterministically. */
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as number),
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as number),
};

export const sleep = (ms: number, t: Timers = realTimers): Promise<void> => new Promise((r) => t.setTimeout(r, ms));

/** Token bucket used to stay under the server's 30 frames/s limit. `take()` resolves when a token is available. */
export class Pacer {
  private tokens: number;
  private last: number;
  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly now: () => number = () => Date.now(),
    private readonly timers: Timers = realTimers,
  ) {
    this.tokens = burst;
    this.last = now();
  }
  async take(): Promise<void> {
    for (;;) {
      const t = this.now();
      this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.ratePerSec);
      this.last = t;
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - this.tokens) / this.ratePerSec) * 1000), this.timers);
    }
  }
}

export { ascii, concat, copy, ctEqual, randomBytes, wipe } from '../crypto/bytes';
