/**
 * Monotonic high-water mark of the highest sender-chain counter ever issued, per (chat, skId).
 * It lives OUTSIDE the main LocalStore on purpose: a restored backup of the store brings back an old chain state but
 * not this mark, so reuse of a (skId, n) pair (= AES-GCM key + nonce reuse) is detected before sealing.
 *
 * Fail-closed rule (messages.ts): a chain that has already issued counters (n > 0) but has no readable mark is
 * "unverifiable" and is rotated before the first seal of this engine run. So a missing/unreadable/throwing mark can never
 * make the engine reuse a counter; at worst it costs one extra rotation.
 */
import type { HighWaterStore } from './types';

export class MemoryHighWater implements HighWaterStore {
  readonly durable = false;
  private readonly m = new Map<string, number>();
  get(key: string): number | undefined {
    return this.m.get(key);
  }
  set(key: string, n: number): void {
    if (n > (this.m.get(key) ?? -1)) this.m.set(key, n);
  }
}

export class LocalStorageHighWater implements HighWaterStore {
  readonly durable = true;
  constructor(private readonly ls: Pick<Storage, 'getItem' | 'setItem'>) {}
  /** May throw (blocked storage); the engine treats a throw as "no verifiable mark". */
  get(key: string): number | undefined {
    const v = this.ls.getItem('hwm:' + key);
    if (v === null) return undefined;
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  /** May throw (quota / blocked); the engine reports a warning and keeps sending. */
  set(key: string, n: number): void {
    const cur = this.get(key);
    if (cur === undefined || n > cur) this.ls.setItem('hwm:' + key, String(n));
  }
}

/** Separate IndexedDB database (default name 'hw'), independent of the main store's database. */
export class IdbHighWater implements HighWaterStore {
  readonly durable = true;
  private db: Promise<IDBDatabase> | undefined;
  constructor(
    private readonly factory: IDBFactory = globalThis.indexedDB,
    private readonly name = 'hw',
  ) {}
  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const r = this.factory.open(this.name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('marks');
      r.onsuccess = () => {
        r.result.onversionchange = () => {
          r.result.close(); // a wipe must not be blocked by us; the next use reopens
          this.db = undefined;
        };
        resolve(r.result);
      };
      r.onerror = () => reject(r.error ?? new Error('idb open failed'));
      r.onblocked = () => reject(new Error('idb blocked'));
    });
    return this.db;
  }
  async get(key: string): Promise<number | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const r = db.transaction('marks').objectStore('marks').get(key);
      r.onsuccess = () => resolve(typeof r.result === 'number' ? r.result : undefined);
      r.onerror = () => reject(r.error ?? new Error('idb get failed'));
    });
  }
  async set(key: string, n: number): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('marks', 'readwrite');
      const st = tx.objectStore('marks');
      const g = st.get(key);
      g.onsuccess = () => {
        if (typeof g.result !== 'number' || n > g.result) st.put(n, key);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('idb set failed'));
      tx.onabort = () => reject(tx.error ?? new Error('idb set aborted'));
    });
  }
}

/** Default: separate IndexedDB 'hw', else localStorage, else memory (non-durable: chains are rotated on the first seal after a restart). */
export function defaultHighWater(): HighWaterStore {
  try {
    if (typeof indexedDB !== 'undefined') return new IdbHighWater(indexedDB);
  } catch {
    /* fall through */
  }
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) return new LocalStorageHighWater(ls);
  } catch {
    /* storage blocked */
  }
  return new MemoryHighWater();
}
