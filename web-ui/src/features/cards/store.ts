/**
 * Per-chat card state storage (checklists, polls; ADR-015). Its own tiny IndexedDB ('cards', one object store keyed by chat id), a copy of the pin store.
 * Row `{h}`: the whole state of the chat (`model.State`) SEALED at rest under the account key through the engine's public facade
 * (`sealForFeature`; AAD = feature + label, the label carries the chat id, so a row cannot be moved to another chat).
 * Nothing here touches the network. The sealer and the IDBFactory are injected, so tests run without an engine.
 */
import { signal } from '@preact/signals';
import { decodeBody, encodeBody } from '../../engine/body';
import { EMPTY, parse, serialize, type BodyCheck, type EventBody, type State } from './model';

export const DB_NAME = 'cards';
export const FEATURE = 'cards';

/** Stored event bodies are re-validated with the receiver's own decoder. */
export const checkBody: BodyCheck = (b) => {
  if (!b || typeof b !== 'object') return null;
  const d = decodeBody(encodeBody(b as never));
  return d && (d.t === 'todo_op' || d.t === 'vote' || d.t === 'article_op') ? (d as EventBody) : null;
};
const STORE = 'c';

export interface Sealer {
  seal(label: string, plain: Uint8Array): Promise<Uint8Array>;
  open(label: string, blob: Uint8Array): Promise<Uint8Array>;
}
interface Row {
  h: Uint8Array;
}

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });
const label = (chatId: string): string => `h:${chatId}`.slice(0, 64);

/** Bumped on every change, so every mounted card re-reads. */
export const cardsVersion = signal(0);

export class CardStore {
  private db: Promise<IDBDatabase> | null = null;
  /** Per-chat write queue: read-modify-write of one row never interleaves. */
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Bumped by clearMemory(): a write or read that started before a lock must not complete after it. */
  private gen = 0;
  /** chatId -> cmids of my queued events as last read / written (memory only; lets the event feed skip chats without any). */
  private readonly pendingIds = new Map<string, ReadonlySet<string>>();
  /** cmids refused by the outbox (memory only, re-derived by sync.reconcile). */
  private readonly failedIds = new Set<string>();

  constructor(
    private readonly sealer: Sealer,
    private readonly factory: () => IDBFactory | undefined = () => globalThis.indexedDB,
  ) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const f = this.factory();
      if (!f) return reject(new Error('IndexedDB unavailable'));
      const r = f.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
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
  private serial<T>(chatId: string, f: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(chatId) ?? Promise.resolve()).then(f, f);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(chatId, tail);
    void tail.then(() => this.chains.get(chatId) === tail && this.chains.delete(chatId));
    return next;
  }
  private async read(chatId: string): Promise<State> {
    const row = (await wrap((await this.tx('readonly')).get(chatId))) as Row | undefined;
    if (!row?.h) return EMPTY;
    return parse(new TextDecoder().decode(await this.sealer.open(label(chatId), row.h)), checkBody);
  }
  private note(chatId: string, s: State): void {
    if (s.own.length) this.pendingIds.set(chatId, new Set(s.own.map((p) => p.cmid)));
    else this.pendingIds.delete(chatId);
    const live = new Set(s.own.map((p) => p.cmid));
    for (const id of this.failedIds) if (!live.has(id) && ![...this.pendingIds.values()].some((v) => v.has(id))) this.failedIds.delete(id);
  }

  /** The state of a chat. Never throws: unreadable (or sealed under another key) is empty. After a lock, empty. */
  load(chatId: string): Promise<State> {
    const gen = this.gen; // taken at the call: a lock between the call and the read drops the result
    return this.serial(chatId, async () => {
      const s = await this.read(chatId).catch(() => EMPTY);
      if (gen !== this.gen) return EMPTY;
      this.note(chatId, s);
      return s;
    });
  }

  /**
   * Read-modify-write. `fn` returns the next state or null (= no change, nothing written). An empty state deletes the row.
   * Resolves with the state as stored (or the current one when unchanged). A lock while writing drops the write.
   */
  update(chatId: string, fn: (s: State) => State | null): Promise<State> {
    const gen = this.gen;
    return this.serial(chatId, async () => {
      const cur = await this.read(chatId).catch(() => EMPTY);
      if (gen !== this.gen) return EMPTY;
      const next = fn(cur);
      if (!next) return cur;
      const empty = !next.cards.size && !next.pending.length && !next.own.length && !next.upTo && !next.sentAt;
      const row = empty ? null : ({ h: await this.sealer.seal(label(chatId), new TextEncoder().encode(serialize(next))) } satisfies Row);
      if (gen !== this.gen) return EMPTY;
      const st = await this.tx('readwrite'); // opened after the async seal: a transaction must not idle across an await (WebKit commits it)
      if (row) await wrap(st.put(row, chatId));
      else await wrap(st.delete(chatId));
      if (gen !== this.gen) return EMPTY;
      this.note(chatId, next);
      cardsVersion.value++;
      return next;
    });
  }

  /** cmids of my queued events of a chat as last seen by this store (memory; empty: none, or not loaded yet). */
  pendingCmids(chatId: string): ReadonlySet<string> | undefined {
    return this.pendingIds.get(chatId);
  }
  isFailed(cmid: string): boolean {
    return this.failedIds.has(cmid);
  }
  setFailed(cmid: string, failed: boolean): void {
    if (this.failedIds.has(cmid) === failed) return;
    if (failed) this.failedIds.add(cmid);
    else this.failedIds.delete(cmid);
    cardsVersion.value++;
  }

  /** The chat is gone: its row is dropped. */
  forget(chatId: string): Promise<void> {
    return this.serial(chatId, async () => {
      const st = await this.tx('readwrite');
      await wrap(st.delete(chatId));
      this.pendingIds.delete(chatId);
      cardsVersion.value++;
    });
  }

  /** Removes the rows of chats that no longer exist on this device (a delete that happened while this code was not loaded). */
  async sweep(existing: ReadonlySet<string>): Promise<number> {
    const keys = (await wrap((await this.tx('readonly')).getAllKeys())) as string[];
    let n = 0;
    for (const k of keys) {
      if (!existing.has(k)) {
        await this.forget(k);
        n++;
      }
    }
    return n;
  }

  /** In-memory state goes away (lock). Rows stay (they are sealed). */
  clearMemory(): void {
    this.pendingIds.clear();
    this.failedIds.clear();
    this.gen++;
    cardsVersion.value++;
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
