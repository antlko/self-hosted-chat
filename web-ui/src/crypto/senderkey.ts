import { type Bytes, concat, copy, expectLen, randomBytes, randomU32, readU32, u32, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { chainStep, msgKeyNonce } from './primitives';

export const MAX_SKIP = 2000;
export const SKIPPED_TTL_MS = 30 * 24 * 3600 * 1000;
export const ROTATE_AFTER_MESSAGES = 1000;
export const ROTATE_AFTER_MS = 7 * 24 * 3600 * 1000;
const MAX_COUNTER = 0xffffffff;

const VERSION = 1;
const KIND_SENDER = 1;
const KIND_RECEIVER = 2;

/** Tiny promise mutex so concurrent async callers cannot reuse a chain key. */
class Lock {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.tail.then(fn, fn);
    this.tail = r.catch(() => undefined);
    return r;
  }
}

/**
 * Rewind protection: whether an incoming SKD may replace/install a chain.
 * `existing` is the stored chain for the same (senderDev, skId), if any. A re-delivered
 * or old SKD (nStart <= existing.next) must NOT reopen consumed counters.
 */
export function shouldInstallSkd(existing: ReceiverChain | undefined, skd: { skId: number; nStart: number }): boolean {
  if (!existing || existing.skId !== skd.skId) return true;
  return skd.nStart > existing.next;
}

/** Returns the chain to store for this SKD: a new chain, or throws REPLAY if it would rewind `existing`. */
export function installSkd(existing: ReceiverChain | undefined, skd: { skId: number; nStart: number; ck: Uint8Array }): ReceiverChain {
  if (!shouldInstallSkd(existing, skd)) throw new CryptoError('REPLAY', 'SKD would rewind an existing chain');
  return ReceiverChain.create(skd.skId, skd.nStart, skd.ck);
}

export interface MessageKey {
  n: number;
  key: Bytes;
  nonce: Bytes;
}

export class SenderChain {
  private _n: number;
  private ck: Bytes;
  private readonly lock = new Lock();
  readonly skId: number;

  private constructor(skId: number, n: number, ck: Bytes) {
    this.skId = skId;
    this._n = n;
    this.ck = ck;
  }

  /** New chain: random skId and CK_0. */
  static create(): SenderChain {
    return new SenderChain(randomU32(), 0, randomBytes(32));
  }

  static fromState(skId: number, n: number, ck: Uint8Array): SenderChain {
    u32(skId);
    u32(n);
    expectLen(ck, 32, 'chain key');
    return new SenderChain(skId, n, copy(ck));
  }

  get n(): number {
    return this._n;
  }

  /**
   * Derive key/nonce for the current counter, advance, and overwrite the old chain key.
   * The caller MUST persist the advanced chain state (serialize) BEFORE sending the message:
   * reusing a counter with different plaintext reuses an AES-GCM key/nonce. If state is ever
   * restored/rolled back, the sender key MUST be rotated (new skId + redistribute).
   */
  advance(): Promise<MessageKey> {
    return this.lock.run(() =>
      guard(async () => {
        if (this._n === MAX_COUNTER) throw new CryptoError('TOO_FAR_AHEAD', 'chain exhausted');
        const { mk, next } = await chainStep(this.ck);
        const { key, nonce } = await msgKeyNonce(mk);
        wipe(mk, this.ck);
        const n = this._n;
        this.ck = next;
        this._n = n + 1;
        return { n, key, nonce };
      }),
    );
  }

  /** Copy of (skId, n, CK_n) for distribution to a new member via SKD. Caller must wipe ck. */
  snapshot(): { skId: number; n: number; ck: Bytes } {
    return { skId: this.skId, n: this._n, ck: copy(this.ck) };
  }

  /** Plain bytes; the caller must encrypt them at rest with the LDK. */
  serialize(): Bytes {
    return concat(new Uint8Array([VERSION, KIND_SENDER]), u32(this.skId), u32(this._n), this.ck);
  }

  static deserialize(b: Uint8Array): SenderChain {
    expectLen(b, 42, 'sender chain state');
    if (b[0] !== VERSION || b[1] !== KIND_SENDER) throw new CryptoError('UNSUPPORTED', 'sender chain state version');
    return new SenderChain(readU32(b, 2), readU32(b, 6), copy(b.subarray(10, 42)));
  }

  destroy(): void {
    wipe(this.ck);
  }
}

interface Skipped {
  mk: Bytes;
  ts: number;
}

export class ReceiverChain {
  private _next: number;
  private ck: Bytes;
  private skipped = new Map<number, Skipped>();
  private readonly lock = new Lock();
  readonly skId: number;

  private constructor(skId: number, next: number, ck: Bytes) {
    this.skId = skId;
    this._next = next;
    this.ck = ck;
  }

  /** Chain starting at counter `next` (n_start from an SKD) with chain key CK_next. */
  static create(skId: number, next: number, ck: Uint8Array): ReceiverChain {
    u32(skId);
    u32(next);
    expectLen(ck, 32, 'chain key');
    return new ReceiverChain(skId, next, copy(ck));
  }

  get next(): number {
    return this._next;
  }

  get skippedCount(): number {
    return this.skipped.size;
  }

  /** Serialises state-changing operations (derive + commit) for this chain. */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.lock.run(fn);
  }

  /**
   * Derive the message key for counter n WITHOUT changing state. Call commit()
   * only after the message authenticated and decrypted; call discard() otherwise.
   * Must be called inside exclusive().
   */
  async derive(n: number, nowMs: number): Promise<{ key: Bytes; nonce: Bytes; commit: () => void; discard: () => void }> {
    return guard(async () => {
      u32(n);
      const hit = n < this._next ? this.skipped.get(n) : undefined;
      if (n < this._next) {
        if (!hit) throw new CryptoError('REPLAY');
        const { key, nonce } = await msgKeyNonce(hit.mk);
        return {
          key,
          nonce,
          commit: () => {
            wipe(hit.mk);
            this.skipped.delete(n);
          },
          discard: () => wipe(key, nonce),
        };
      }
      if (n === MAX_COUNTER || n - this._next > MAX_SKIP) throw new CryptoError('TOO_FAR_AHEAD');
      let ck = copy(this.ck);
      const fresh: [number, Bytes][] = [];
      for (let i = this._next; i < n; i++) {
        const s = await chainStep(ck);
        wipe(ck);
        fresh.push([i, s.mk]);
        ck = s.next;
      }
      const s = await chainStep(ck);
      wipe(ck);
      const { key, nonce } = await msgKeyNonce(s.mk);
      wipe(s.mk);
      return {
        key,
        nonce,
        commit: () => {
          wipe(this.ck);
          this.ck = s.next;
          this._next = n + 1;
          for (const [i, mk] of fresh) this.skipped.set(i, { mk, ts: nowMs });
          this.evict();
        },
        discard: () => {
          wipe(key, nonce, s.next);
          for (const [, mk] of fresh) wipe(mk);
        },
      };
    });
  }

  private evict(): void {
    if (this.skipped.size <= MAX_SKIP) return;
    const keys = [...this.skipped.keys()].sort((a, b) => a - b);
    for (const k of keys.slice(0, this.skipped.size - MAX_SKIP)) {
      wipe(this.skipped.get(k)!.mk);
      this.skipped.delete(k);
    }
  }

  /** Drop skipped keys older than 30 days; returns number removed. */
  pruneExpired(nowMs: number): number {
    let removed = 0;
    for (const [n, e] of this.skipped) {
      if (nowMs - e.ts > SKIPPED_TTL_MS) {
        wipe(e.mk);
        this.skipped.delete(n);
        removed++;
      }
    }
    return removed;
  }

  /** Plain bytes; the caller must encrypt them at rest with the LDK. */
  serialize(): Bytes {
    const entries = [...this.skipped.entries()].sort((a, b) => a[0] - b[0]);
    const out = new Uint8Array(10 + 32 + 4 + entries.length * 44);
    out[0] = VERSION;
    out[1] = KIND_RECEIVER;
    const dv = new DataView(out.buffer);
    dv.setUint32(2, this.skId);
    dv.setUint32(6, this._next);
    out.set(this.ck, 10);
    dv.setUint32(42, entries.length);
    let o = 46;
    for (const [n, e] of entries) {
      dv.setUint32(o, n);
      if (!Number.isSafeInteger(e.ts) || e.ts < 0) throw new CryptoError('INTERNAL', 'bad skipped-key timestamp');
      dv.setBigUint64(o + 4, BigInt(e.ts));
      out.set(e.mk, o + 12);
      o += 44;
    }
    return out;
  }

  static deserialize(b: Uint8Array): ReceiverChain {
    if (!(b instanceof Uint8Array) || b.length < 46) throw new CryptoError('MALFORMED', 'receiver chain state');
    if (b[0] !== VERSION || b[1] !== KIND_RECEIVER) throw new CryptoError('UNSUPPORTED', 'receiver chain state version');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const count = dv.getUint32(42);
    if (count > MAX_SKIP || b.length !== 46 + count * 44) throw new CryptoError('MALFORMED', 'receiver chain state length');
    const next = dv.getUint32(6);
    const rc = new ReceiverChain(dv.getUint32(2), next, copy(b.subarray(10, 42)));
    let o = 46;
    for (let i = 0; i < count; i++) {
      const n = dv.getUint32(o);
      const ts = Number(dv.getBigUint64(o + 4));
      if (n >= next || rc.skipped.has(n) || !Number.isSafeInteger(ts)) throw new CryptoError('MALFORMED', 'receiver chain state entry');
      rc.skipped.set(n, { mk: copy(b.subarray(o + 12, o + 44)), ts });
      o += 44;
    }
    return rc;
  }

  destroy(): void {
    wipe(this.ck);
    for (const e of this.skipped.values()) wipe(e.mk);
    this.skipped.clear();
  }
}
