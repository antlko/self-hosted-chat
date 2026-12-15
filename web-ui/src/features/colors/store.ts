/**
 * Local colour preferences, sealed at rest: ONE small record in its own IndexedDB ('chatcolor'), `{v:1, list, chats:{chatId: paletteId}}`
 * encrypted with the account key through the engine's public facade (`sealForFeature`, label 'prefs'). Never sent anywhere. A value read back is
 * re-validated (unknown palette ids are dropped, at most MAX_CHATS entries), so a damaged row can only lose colours. The sealer and the
 * IDBFactory are injected, so tests run without an engine.
 */
import { EMPTY_PREFS, colorPrefs, type ColorPrefs } from './state';
import { sanitizeColorId } from './palette';

export const DB_NAME = 'chatcolor';
export const FEATURE = 'chatcolor';
const STORE = 'c';
const KEY = 'prefs';
const LABEL = 'prefs';
export const MAX_CHATS = 5000;

export interface Sealer {
  seal(label: string, plain: Uint8Array): Promise<Uint8Array>;
  open(label: string, blob: Uint8Array): Promise<Uint8Array>;
}

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });

/** Anything -> valid prefs. */
export function sanitizePrefs(v: unknown): ColorPrefs {
  if (!v || typeof v !== 'object') return EMPTY_PREFS;
  const o = v as Record<string, unknown>;
  const chats: Record<string, string> = {};
  if (o.chats && typeof o.chats === 'object') {
    for (const [k, x] of Object.entries(o.chats as Record<string, unknown>).slice(0, MAX_CHATS)) {
      const id = sanitizeColorId(x);
      if (id && k.length <= 128) chats[k] = id;
    }
  }
  return { list: sanitizeColorId(o.list), chats };
}

export class ColorStore {
  private db: Promise<IDBDatabase> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private cur: ColorPrefs | null = null;
  private gen = 0;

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
          r.result.close(); // a wipe must never be blocked by us
          this.db = null;
        };
        resolve(r.result);
      };
      r.onerror = () => reject(r.error ?? new Error('idb open failed'));
    });
    return this.db.catch((e) => {
      this.db = null;
      throw e;
    });
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async read(): Promise<ColorPrefs> {
    if (this.cur) return this.cur;
    const gen = this.gen;
    const db = await this.open();
    const blob = (await wrap(db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY))) as Uint8Array | undefined;
    let prefs = EMPTY_PREFS;
    if (blob) {
      try {
        prefs = sanitizePrefs(JSON.parse(new TextDecoder().decode(await this.sealer.open(LABEL, blob))));
      } catch {
        prefs = EMPTY_PREFS; // wrong key / damaged: start empty (the next write replaces it)
      }
    }
    if (gen === this.gen) this.cur = prefs;
    return prefs;
  }

  private async write(next: ColorPrefs): Promise<void> {
    const sealed = await this.sealer.seal(LABEL, new TextEncoder().encode(JSON.stringify({ v: 1, ...next })));
    const db = await this.open();
    const tx = db.transaction(STORE, 'readwrite');
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('idb write failed'));
    });
    tx.objectStore(STORE).put(sealed, KEY);
    await done;
    this.cur = next;
    colorPrefs.value = next;
  }

  /** Reads the record and publishes it to the signal. */
  load(): Promise<ColorPrefs> {
    return this.serial(async () => {
      const p = await this.read();
      colorPrefs.value = p;
      return p;
    });
  }

  /** Chat colour for me: '' removes it. */
  setChat(chatId: string, id: string): Promise<void> {
    return this.serial(async () => {
      const cur = await this.read();
      const chats = { ...cur.chats };
      const v = sanitizeColorId(id);
      if (v) chats[chatId] = v;
      else delete chats[chatId];
      await this.write({ ...cur, chats });
    });
  }

  /** Chat-list panel colour: '' = the app's own. */
  setList(id: string): Promise<void> {
    return this.serial(async () => {
      const cur = await this.read();
      await this.write({ ...cur, list: sanitizeColorId(id) });
    });
  }

  /** A chat was deleted on this device. */
  forget(chatId: string): Promise<void> {
    return this.serial(async () => {
      const cur = await this.read();
      if (!(chatId in cur.chats)) return;
      const chats = { ...cur.chats };
      delete chats[chatId];
      await this.write({ ...cur, chats });
    });
  }

  /** Lock: the decrypted copy goes away (the row stays sealed). */
  clearMemory(): void {
    this.cur = null;
    this.gen++;
    colorPrefs.value = EMPTY_PREFS;
  }

  /** Sign-out / erase: the whole database. */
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
