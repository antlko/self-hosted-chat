/**
 * Device-local, per-chat wallpaper storage. Its own tiny IndexedDB ('wallpaper', one object store keyed by chat id).
 * Every value is SEALED at rest under the account key through the engine's public facade (`sealForFeature`; AAD = feature + label, the label
 * carries the chat id, so a row cannot be moved to another chat). Nothing here ever touches the network.
 * The sealer and the IDBFactory are injected, so tests run without an engine.
 */
import { signal } from '@preact/signals';
import { NONE, parse, serialize, type Wallpaper } from './model';

export const DB_NAME = 'wallpaper';
export const FEATURE = 'wallpaper';
const STORE = 'w';

export interface Sealer {
  seal(label: string, plain: Uint8Array): Promise<Uint8Array>;
  open(label: string, blob: Uint8Array): Promise<Uint8Array>;
}

interface Row {
  /** sealed settings JSON */
  s: Uint8Array;
  /** sealed photo bytes (JPEG), only for kind 'photo' */
  p?: Uint8Array;
}

export interface Loaded {
  wp: Wallpaper;
  /** Object URL of the custom photo (revoked on replace / forget / lock). */
  url?: string;
}

/** Bumped on every change, so every mounted layer (and the picker's preview behind the panel) re-reads. */
export const wallpaperVersion = signal(0);

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
const sLabel = (chatId: string): string => `s:${chatId}`.slice(0, 64);
const pLabel = (chatId: string): string => `p:${chatId}`.slice(0, 64);

export class WallpaperStore {
  private db: Promise<IDBDatabase> | null = null;
  private readonly cache = new Map<string, Promise<Loaded>>();
  private readonly urls = new Set<string>();
  /** Bumped by clearMemory(): a read that started before a lock must not create an object URL after it. */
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

  private async read(chatId: string): Promise<Loaded> {
    const gen = this.gen;
    const row = (await wrap((await this.tx('readonly')).get(chatId))) as Row | undefined;
    if (!row) return { wp: { ...NONE } };
    let photo: Uint8Array | undefined;
    if (row.p) photo = await this.sealer.open(pLabel(chatId), row.p).catch(() => undefined);
    const wp = parse(dec(await this.sealer.open(sLabel(chatId), row.s)), !!photo);
    if (gen !== this.gen) return { wp: { ...NONE } }; // locked while reading: nothing decrypted survives
    if (wp.kind === 'photo' && photo) {
      const url = URL.createObjectURL(new Blob([photo as BlobPart], { type: 'image/jpeg' }));
      this.urls.add(url);
      return { wp, url };
    }
    return { wp };
  }

  /** The wallpaper of a chat ('none' when unset, unreadable or sealed under another key). Never throws. */
  load(chatId: string): Promise<Loaded> {
    let p = this.cache.get(chatId);
    if (!p) {
      p = this.read(chatId).catch(() => ({ wp: { ...NONE } }));
      this.cache.set(chatId, p);
    }
    return p;
  }

  private async put(chatId: string, row: Row | null): Promise<void> {
    const st = await this.tx('readwrite');
    if (row) await wrap(st.put(row, chatId));
    else await wrap(st.delete(chatId));
    this.drop(chatId);
    wallpaperVersion.value++;
  }
  private drop(chatId: string): void {
    const old = this.cache.get(chatId);
    this.cache.delete(chatId);
    void old?.then((l) => {
      if (l.url) {
        URL.revokeObjectURL(l.url);
        this.urls.delete(l.url);
      }
    });
  }

  /** Saves settings. `photo`: new JPEG bytes (kind 'photo'); omitted = keep the stored photo. kind 'none' removes the row. */
  async save(chatId: string, wp: Wallpaper, photo?: Uint8Array): Promise<void> {
    if (wp.kind === 'none') return this.forget(chatId);
    const old = (await wrap((await this.tx('readonly')).get(chatId))) as Row | undefined;
    const row: Row = { s: await this.sealer.seal(sLabel(chatId), enc(serialize(wp))) };
    if (wp.kind === 'photo') {
      if (photo) row.p = await this.sealer.seal(pLabel(chatId), photo);
      else if (old?.p) row.p = old.p;
      else throw new Error('no photo');
    }
    await this.put(chatId, row);
  }

  async forget(chatId: string): Promise<void> {
    await this.put(chatId, null);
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

  /** In-memory decrypted state goes away (lock): object URLs revoked, cache emptied. Rows stay (they are sealed). */
  clearMemory(): void {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls.clear();
    this.cache.clear();
    this.gen++;
    wallpaperVersion.value++;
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
