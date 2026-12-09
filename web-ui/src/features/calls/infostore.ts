/**
 * Call details storage (ADR-009). Its own tiny IndexedDB ('callinfo', one object store keyed by [chatId, callId]).
 * Row `{t, b}`: `b` is the summary JSON SEALED at rest under the account key through the engine's public facade (`sealForFeature`; the AAD
 * label carries chat id AND call id, so a row cannot be moved to another call or chat); `t` is the end time (ms) kept in the clear only to
 * order evictions. Bounded: the newest MAX_PER_CHAT rows per chat and MAX_TOTAL overall. Nothing here ever touches the network.
 * The sealer and the IDBFactory are injected, so tests run without an engine.
 */
import { type CallSummary, sanitizeSummary } from '../../calls/callinfo';

export const DB_NAME = 'callinfo';
export const FEATURE = 'callinfo';
const STORE = 'c';
export const MAX_PER_CHAT = 200;
export const MAX_TOTAL = 1000;

export interface Sealer {
  seal(label: string, plain: Uint8Array): Promise<Uint8Array>;
  open(label: string, blob: Uint8Array): Promise<Uint8Array>;
}
interface Row {
  t: number;
  b: Uint8Array;
}

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });
/** AAD label (the engine caps it at 64 chars). Short ids are used as they are; longer ones are hashed to a fixed length, never truncated, so the chat+call binding cannot weaken. */
export async function labelOf(chatId: string, callId: string): Promise<string> {
  const plain = `c:${chatId}:${callId}`;
  if (plain.length <= 64) return plain;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${chatId.length}:${chatId}${callId}`)));
  let hex = '';
  for (const b of d.subarray(0, 24)) hex += b.toString(16).padStart(2, '0');
  return `h:${hex}`;
}

export class CallInfoStore {
  private db: Promise<IDBDatabase> | null = null;
  /** Bumped by clearMemory(): a read that started before a lock must not return decrypted content after it. */
  private gen = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly sealer: Sealer,
    private readonly factory: () => IDBFactory | undefined = () => globalThis.indexedDB,
  ) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const f = this.factory();
      if (!f) return reject(new Error('IndexedDB unavailable'));
      const r = f.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const st = r.result.createObjectStore(STORE);
        st.createIndex('t', 't');
      };
      r.onsuccess = () => {
        r.result.onversionchange = () => {
          r.result.close(); // a wipe (deleteDatabase) must never be blocked by us
          this.db = null;
        };
        resolve(r.result);
      };
      r.onerror = () => reject(r.error ?? new Error('idb open failed'));
      r.onblocked = () => reject(new Error('idb open blocked'));
    });
    this.db.catch(() => (this.db = null));
    return this.db;
  }
  private async tx(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.open()).transaction(STORE, mode).objectStore(STORE);
  }
  /** Writes and deletes never interleave (the cap sweep reads, then deletes). */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f, f);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Stores the summary of one call (replaces an older one of the same call) and trims to the caps. Throws when storage or sealing fails. */
  put(chatId: string, callId: string, summary: CallSummary): Promise<void> {
    return this.serial(async () => {
      const b = await this.sealer.seal(await labelOf(chatId, callId), new TextEncoder().encode(JSON.stringify(summary)));
      const st = await this.tx('readwrite');
      await wrap(st.put({ t: summary.at, b } satisfies Row, [chatId, callId]));
      await this.trim(chatId);
    });
  }

  /** The stored summary, or null (none, unreadable, sealed under another key, or locked while reading). Never throws. */
  async get(chatId: string, callId: string): Promise<CallSummary | null> {
    const gen = this.gen;
    try {
      const row = (await wrap((await this.tx('readonly')).get([chatId, callId]))) as Row | undefined;
      if (!row) return null;
      const plain = await this.sealer.open(await labelOf(chatId, callId), row.b);
      if (gen !== this.gen) return null;
      return sanitizeSummary(JSON.parse(new TextDecoder().decode(plain)));
    } catch {
      return null;
    }
  }

  private async trim(chatId: string): Promise<void> {
    const st = await this.tx('readwrite');
    const range = IDBKeyRange.bound([chatId], [chatId, []]);
    const rows = (await wrap(st.getAll(range))) as Row[];
    if (rows.length > MAX_PER_CHAT) {
      const keys = (await wrap(st.getAllKeys(range))) as IDBValidKey[];
      const order = keys.map((k, i) => ({ k, t: rows[i]!.t })).sort((a, b) => a.t - b.t);
      for (const o of order.slice(0, rows.length - MAX_PER_CHAT)) await wrap(st.delete(o.k));
    }
    const total = await wrap(st.count());
    if (total > MAX_TOTAL) {
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        // oldest first, only as many as must go
        const out: IDBValidKey[] = [];
        const c = st.index('t').openKeyCursor();
        c.onsuccess = () => {
          const cur = c.result;
          if (!cur || out.length >= total - MAX_TOTAL) return resolve(out);
          out.push(cur.primaryKey);
          cur.continue();
        };
        c.onerror = () => reject(c.error ?? new Error('idb cursor failed'));
      });
      for (const k of keys) await wrap(st.delete(k));
    }
  }

  /** The chat is gone: all its call details go. */
  forget(chatId: string): Promise<void> {
    return this.serial(async () => {
      await wrap((await this.tx('readwrite')).delete(IDBKeyRange.bound([chatId], [chatId, []])));
    });
  }

  /** Lock: a read in flight drops its result. Rows stay (they are sealed); nothing decrypted is kept in memory by this class. */
  clearMemory(): void {
    this.gen++;
  }

  /** Deletes the whole database (sign-out / erase). */
  async dropAll(): Promise<void> {
    this.clearMemory();
    const f = this.factory();
    if (!f) return;
    try {
      (await this.db)?.close();
    } catch {
      /* never opened */
    }
    this.db = null;
    await new Promise<void>((resolve) => {
      const r = f.deleteDatabase(DB_NAME);
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
  }
}
