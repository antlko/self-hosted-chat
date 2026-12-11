/**
 * Per-chat wallpaper storage. Its own tiny IndexedDB ('wallpaper', one object store keyed by chat id).
 * Row `{s?, p?, h?}`, every part SEALED at rest under the account key through the engine's public facade (`sealForFeature`; AAD = feature +
 * label, the label carries the chat id, so a part cannot be moved to another chat or slot):
 *  - `s` (+ `p`, the photo): the LOCAL OVERRIDE ("for me", device-local, never sent). Rows written before ADR-007 hold only these and stay local.
 *  - `h`: the SHARED slot of a direct chat (ADR-007): `{wp, ref?, seq, upTo, lastAt, sentAt, pending?, qid?, prev?}`, written only by `updateShared` (sync.ts).
 *  - `q`: the sealed JPEG of a shared PHOTO (label `q:<chatId>`), downloaded ONCE and kept here (never fetched again); `h.qid` names the media id
 *    the bytes belong to. It is freed as soon as neither the shared slot nor my pending Apply refers to that media id.
 * Effective value (`load`): local override, else my pending (queued, unconfirmed) Apply, else shared, else none; `source` says which.
 * Nothing here ever touches the network. The sealer and the IDBFactory are injected, so tests run without an engine.
 */
import { signal } from '@preact/signals';
import { EMPTY_SLOT, NONE, isMediaId, parse, sanitize, sanitizePair, sanitizeSlot, serialize, type PhotoRef, type Slot, type Wallpaper } from './model';
export const DB_NAME = 'wallpaper';
export const FEATURE = 'wallpaper';
const STORE = 'w';

export interface Sealer {
  seal(label: string, plain: Uint8Array): Promise<Uint8Array>;
  open(label: string, blob: Uint8Array): Promise<Uint8Array>;
}

interface Row {
  /** sealed local-override settings JSON (optional since ADR-007: a chat may only have a shared slot) */
  s?: Uint8Array;
  /** sealed local-override photo bytes (JPEG), only for kind 'photo' */
  p?: Uint8Array;
  /** sealed shared slot */
  h?: Uint8Array;
  /** sealed bytes of the shared photo (JPEG) */
  q?: Uint8Array;
}

/** The shared slot as stored. `pending`: my Apply that is queued / not yet seen as a stored row. */
export interface Shared extends Slot {
  /** `at` of the last body this device sent for the chat (the next one is max(now, sentAt + 1)). */
  sentAt: number;
  pending?: { wp: Wallpaper; at: number; cmid: string; ref?: PhotoRef };
  /** media id of the bytes held in the row's `q` part */
  qid?: string;
  /** What the chat shows while the shared photo is not downloaded yet: the preset / none that was shared before it. */
  prev?: Wallpaper;
}
export const EMPTY_SHARED: Shared = { ...EMPTY_SLOT, sentAt: 0 };

export type Source = 'local' | 'pending' | 'shared' | 'none';

export interface Loaded {
  /** The effective wallpaper. */
  wp: Wallpaper;
  /** Object URL of a photo (source 'local', or a shared / pending photo whose bytes are on this device; revoked on replace / forget / lock). */
  url?: string;
  source: Source;
  /** My Apply that is not confirmed yet; `failed`: the outbox refused it ("Not sent, tap to retry"). Present whenever one exists. */
  pending?: { cmid: string; failed: boolean };
}

const wrap = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('idb request failed'));
  });
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
const sLabel = (chatId: string): string => `s:${chatId}`.slice(0, 64);
const pLabel = (chatId: string): string => `p:${chatId}`.slice(0, 64);
const hLabel = (chatId: string): string => `h:${chatId}`.slice(0, 64);
const qLabel = (chatId: string): string => `q:${chatId}`.slice(0, 64);

const wpJson = (w: Wallpaper) => ({ kind: w.kind, id: w.id, blur: w.blur, dim: w.dim, pattern: w.pattern });
function serializeShared(h: Shared): string {
  return JSON.stringify({
    v: 1,
    wp: wpJson(h.wp),
    ...(h.ref ? { ref: h.ref } : {}),
    seq: h.seq,
    upTo: h.upTo,
    lastAt: h.lastAt,
    sentAt: h.sentAt,
    ...(h.qid ? { qid: h.qid } : {}),
    ...(h.prev ? { prev: wpJson(h.prev) } : {}),
    ...(h.pending ? { pending: { wp: wpJson(h.pending.wp), at: h.pending.at, cmid: h.pending.cmid, ...(h.pending.ref ? { ref: h.pending.ref } : {}) } } : {}),
  });
}
function parseShared(text: string): Shared {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const slot = sanitizeSlot(o);
    const sentAt = typeof o.sentAt === 'number' && Number.isSafeInteger(o.sentAt) && o.sentAt > 0 ? o.sentAt : 0;
    const p = (o.pending && typeof o.pending === 'object' ? o.pending : null) as Record<string, unknown> | null;
    const pair = p ? sanitizePair(p.wp, p.ref) : { wp: NONE, ref: undefined }; // preset, photo (with its ref) or none (an Apply of the default)
    const ok = !!p && typeof p.cmid === 'string' && p.cmid !== '' && p.cmid.length <= 64 && typeof p.at === 'number' && Number.isSafeInteger(p.at);
    const prev = o.prev ? sanitize(o.prev, false) : undefined;
    return {
      ...slot,
      sentAt,
      ...(isMediaId(o.qid) ? { qid: o.qid } : {}),
      ...(prev && prev.kind === 'preset' ? { prev } : {}),
      ...(ok ? { pending: { wp: pair.wp, at: p.at as number, cmid: p.cmid as string, ...(pair.ref ? { ref: pair.ref } : {}) } } : {}),
    };
  } catch {
    return EMPTY_SHARED;
  }
}

/** Bumped on every change, so every mounted layer (and the picker's preview behind the panel) re-reads. */
export const wallpaperVersion = signal(0);

export class WallpaperStore {
  private db: Promise<IDBDatabase> | null = null;
  private readonly cache = new Map<string, Promise<Loaded>>();
  private readonly urls = new Set<string>();
  /** Per-chat write queue: read-modify-write of one row never interleaves (feed batches, Apply, local save). */
  private readonly chains = new Map<string, Promise<unknown>>();
  /** chatId -> cmid of my pending Apply, as last read or written (memory only; lets the event feed skip chats without one). */
  private readonly pendingIds = new Map<string, string>();
  /** chatIds whose pending Apply was refused by the outbox (memory only, re-derived from the outbox by sync.reconcile). */
  private readonly failed = new Set<string>();
  /** Bumped by clearMemory(): a read that started before a lock must not create an object URL or fill memory after it. */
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
  private async getRow(chatId: string): Promise<Row | undefined> {
    return (await wrap((await this.tx('readonly')).get(chatId))) as Row | undefined;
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
  private async openShared(chatId: string, row: Row | undefined): Promise<Shared> {
    if (!row?.h) return EMPTY_SHARED;
    return parseShared(dec(await this.sealer.open(hLabel(chatId), row.h)));
  }

  private async read(chatId: string): Promise<Loaded> {
    const gen = this.gen;
    const none: Loaded = { wp: { ...NONE }, source: 'none' };
    const row = await this.getRow(chatId);
    if (!row) return none;
    let photo: Uint8Array | undefined;
    if (row.p) photo = await this.sealer.open(pLabel(chatId), row.p).catch(() => undefined);
    const local = row.s ? await this.sealer.open(sLabel(chatId), row.s).then((b) => parse(dec(b), !!photo), () => ({ ...NONE })) : { ...NONE };
    const h = row.h ? await this.sealer.open(hLabel(chatId), row.h).then((b) => parseShared(dec(b)), () => EMPTY_SHARED) : EMPTY_SHARED;
    if (gen !== this.gen) return none; // locked while reading: nothing decrypted survives (no object URL, no memory)
    if (h.pending) this.pendingIds.set(chatId, h.pending.cmid);
    else this.pendingIds.delete(chatId);
    const pending = h.pending ? { cmid: h.pending.cmid, failed: false } : undefined;
    const extra = pending ? { pending } : {};
    /** Object URL of the shared photo bytes when they belong to `id` (else undefined: not downloaded yet). */
    const sharedUrl = async (id: string | undefined): Promise<string | undefined> => {
      if (!id || !row.q || h.qid !== id) return undefined;
      const bytes = await this.sealer.open(qLabel(chatId), row.q).catch(() => undefined);
      if (!bytes || gen !== this.gen) return undefined;
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
      this.urls.add(url);
      return url;
    };
    if (local.kind === 'photo' && photo) {
      const url = URL.createObjectURL(new Blob([photo as BlobPart], { type: 'image/jpeg' }));
      this.urls.add(url);
      return { wp: local, url, source: 'local', ...extra };
    }
    if (local.kind !== 'none') return { wp: local, source: 'local', ...extra };
    if (h.pending) {
      if (h.pending.wp.kind !== 'photo') return { wp: h.pending.wp, source: 'pending', ...extra };
      const url = await sharedUrl(h.pending.ref?.mediaId);
      if (url) return { wp: h.pending.wp, url, source: 'pending', ...extra };
      // the photo of my Apply is not readable: show what was there before (shared value), never a broken layer
    }
    if (h.seq >= 0) {
      if (h.wp.kind !== 'photo') return { wp: h.wp, source: 'shared', ...extra };
      const url = await sharedUrl(h.ref?.mediaId);
      if (url) return { wp: h.wp, url, source: 'shared', ...extra };
      return { wp: h.prev ?? { ...NONE }, source: 'shared', ...extra }; // not downloaded yet: the previous background stays
    }
    return { ...none, ...extra };
  }

  /** The effective wallpaper of a chat ('none' when unset, unreadable or sealed under another key). Never throws. */
  async load(chatId: string): Promise<Loaded> {
    let p = this.cache.get(chatId);
    if (!p) {
      p = this.read(chatId).catch(() => ({ wp: { ...NONE }, source: 'none' as const }));
      this.cache.set(chatId, p);
    }
    const l = await p;
    return l.pending && this.failed.has(chatId) ? { ...l, pending: { ...l.pending, failed: true } } : l;
  }

  /** JPEG bytes of the photo the chat shows (my local photo, else the shared / pending photo held on this device). undefined: none. */
  async photoBytes(chatId: string): Promise<Uint8Array | undefined> {
    const row = await this.getRow(chatId);
    if (row?.p) {
      const p = await this.sealer.open(pLabel(chatId), row.p).catch(() => undefined);
      if (p) return p;
    }
    if (!row?.q) return undefined;
    return this.sealer.open(qLabel(chatId), row.q).catch(() => undefined);
  }

  /** The shared slot (incl. my pending Apply) as stored. Never throws; an unreadable slot is empty. */
  getShared(chatId: string): Promise<Shared> {
    return this.serial(chatId, async () => this.openShared(chatId, await this.getRow(chatId)).catch(() => EMPTY_SHARED));
  }

  /** cmid of my pending Apply of that chat as last seen by this store (undefined: none, or not loaded yet). */
  pendingCmid(chatId: string): string | undefined {
    return this.pendingIds.get(chatId);
  }
  isFailed(chatId: string): boolean {
    return this.failed.has(chatId);
  }
  /** Marks the pending Apply of a chat as refused (`true`) or queued again (`false`); the next `load` reports it. */
  setFailed(chatId: string, failed: boolean): void {
    if (this.failed.has(chatId) === failed) return;
    if (failed) this.failed.add(chatId);
    else this.failed.delete(chatId);
    wallpaperVersion.value++;
  }

  private async put(chatId: string, row: Row | null): Promise<void> {
    const st = await this.tx('readwrite');
    if (row && (row.s || row.p || row.h)) await wrap(st.put(row, chatId));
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

  /**
   * Read-modify-write of the shared slot. `fn` gets the current slot and returns the next one (or null = no change, nothing written).
   * `clearLocal`: the local override and its photo are deleted in the same write (a newer shared row was accepted). Resolves with the slot as stored.
   */
  updateShared(chatId: string, fn: (h: Shared) => { h: Shared; clearLocal?: boolean; photo?: { mediaId: string; bytes: Uint8Array } } | null): Promise<Shared> {
    return this.serial(chatId, async () => {
      const row = await this.getRow(chatId);
      const cur = await this.openShared(chatId, row).catch(() => EMPTY_SHARED);
      const r = fn(cur);
      if (!r) return cur;
      // the photo bytes live exactly as long as something refers to their media id (shared slot or my pending Apply)
      const h: Shared = { ...r.h };
      const q: Uint8Array | undefined = r.photo ? await this.sealer.seal(qLabel(chatId), r.photo.bytes) : row?.q;
      if (r.photo) h.qid = r.photo.mediaId;
      if (h.qid && h.qid !== h.ref?.mediaId && h.qid !== h.pending?.ref?.mediaId) delete h.qid;
      const next: Row = { ...row, h: await this.sealer.seal(hLabel(chatId), enc(serializeShared(h))) };
      if (h.qid && q) next.q = q;
      else delete next.q;
      if (r.clearLocal) {
        delete next.s;
        delete next.p;
      }
      await this.put(chatId, next);
      if (h.pending) this.pendingIds.set(chatId, h.pending.cmid);
      else {
        this.pendingIds.delete(chatId);
        this.failed.delete(chatId);
      }
      return h;
    });
  }

  /** Saves the LOCAL override. `photo`: new JPEG bytes (kind 'photo'); omitted = keep the stored photo. kind 'none' clears only the override. */
  save(chatId: string, wp: Wallpaper, photo?: Uint8Array): Promise<void> {
    if (wp.kind === 'none') return this.clearLocal(chatId);
    return this.serial(chatId, async () => {
      const old = await this.getRow(chatId);
      const row: Row = { s: await this.sealer.seal(sLabel(chatId), enc(serialize(wp))) };
      if (old?.h) row.h = old.h;
      if (old?.q) row.q = old.q;
      if (wp.kind === 'photo') {
        if (photo) row.p = await this.sealer.seal(pLabel(chatId), photo);
        else if (old?.p) row.p = old.p;
        else throw new Error('no photo');
      }
      await this.put(chatId, row);
    });
  }

  /** Removes the local override (and its photo); the shared slot stays. */
  clearLocal(chatId: string): Promise<void> {
    return this.serial(chatId, async () => {
      const old = await this.getRow(chatId);
      if (!old || (!old.s && !old.p)) return;
      await this.put(chatId, old.h ? { h: old.h, ...(old.q ? { q: old.q } : {}) } : null);
    });
  }

  /** The chat is gone: the whole row (override, photo, shared slot) is dropped. */
  forget(chatId: string): Promise<void> {
    return this.serial(chatId, async () => {
      await this.put(chatId, null);
      this.pendingIds.delete(chatId);
      this.failed.delete(chatId);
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

  /** In-memory decrypted state goes away (lock): object URLs revoked, cache emptied. Rows stay (they are sealed). */
  clearMemory(): void {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls.clear();
    this.cache.clear();
    this.pendingIds.clear();
    this.failed.clear();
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
