/**
 * Shared chat background, feature-state layer (ADR-007; wire: docs/PROTOCOL.md 5e). Lazy: loaded with the Layer / Picker / Note, and by the
 * single `stored` filter in index.ts. Public API for the UI (Picker, service-line Note, Layer):
 *
 *   isShareable(chatId): boolean                      direct chat (groups never share)
 *   load(chatId): Promise<Loaded>                     {wp, url?, source: 'local'|'pending'|'shared'|'none', pending?: {cmid, failed}}
 *   subscribe(chatId, cb: (l: Loaded) => void): () => void   cb runs at once and whenever the EFFECTIVE value of that chat changes
 *   share(chatId, wp): Promise<ShareResult>           "Apply for both": sends the sealed `wallpaper` body; ok:true no-op if unchanged
 *   retry(chatId): Promise<ShareResult>               re-queues my refused Apply (Loaded.pending.failed)
 *   sharePhoto(chatId, wp, jpeg, opts?)               "Apply for both" with a photo: uploads the encrypted JPEG FIRST, queues the body only when it is complete
 *   photoBytes(chatId)                                JPEG bytes of the photo the chat shows (local, else the shared one on this device)
 *   setLocal(chatId, wp, photo?): Promise<void>       "for me" override (photo only here, never sent)
 *   clearLocal(chatId): Promise<void>                 "Reset (for me)": removes only the override
 *   senderLabel(chatId, userId): string | null        null = me ("You changed ..."), else the member's name ('' unknown -> t('common.unknown'))
 *
 * Feeds (no UI involvement): `applyBatch` (index.ts, engine `stored` event) and `catchUp` (Layer mount). Ordering = model.fold.
 */
import { effect } from '@preact/signals';
import { lockGeneration, onLock } from '../../app/lockCleanup';
import { engine } from '../../app/state';
import { EngineError, WALLPAPER_PHOTO_MAX_BYTES, WALLPAPER_PHOTO_MAX_SIDE, type MessageBody } from '../../engine';
import { decodeBody, encodeBody } from '../../engine/body';
import { randomBytes } from '../../crypto';
import { toB64u } from '../../media/b64';
import { UploadJob, browserUploadDeps, type UploadParams } from '../../media/upload';
import { sniffSize } from '../profile/avatarImage';
import { fetchMediaBlob, limited } from '../media/net';
import { wallpapers as store } from './instance';
import { fold, isJpeg, sameWallpaper, sanitize, toBody, toPhotoBody, type PhotoRef, type Wallpaper } from './model';
import { wallpaperVersion, type Loaded, type Shared } from './store';

export type ShareResult = { ok: true } | { ok: false; error: string };

/** The part of MessageRecord / MessageView this layer reads. */
export interface FeedRow {
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  kind: string;
  state: string;
  body: MessageBody | unknown;
}

export const CATCHUP_CAP = 2000;
const PAGE = 250;

export const isShareable = (chatId: string): boolean => engine.getChat(chatId)?.kind === 'direct';

export function senderLabel(chatId: string, userId: string): string | null {
  const m = engine.getChat(chatId)?.members.find((x) => x.userId === userId);
  if (m?.self || userId === engine.me.userId) return null;
  return m?.name ?? '';
}

export const load = (chatId: string): Promise<Loaded> => store.load(chatId);
export const setLocal = (chatId: string, wp: Wallpaper, photo?: Uint8Array): Promise<void> => store.save(chatId, wp, photo);
export const photoBytes = (chatId: string): Promise<Uint8Array | undefined> => store.photoBytes(chatId);
export const clearLocal = (chatId: string): Promise<void> => store.clearLocal(chatId);

const key = (l: Loaded): string => JSON.stringify([l.wp, l.source, !!l.url, l.pending]);
export function subscribe(chatId: string, cb: (l: Loaded) => void): () => void {
  let live = true;
  let prev = '';
  let token = 0;
  const off = effect(() => {
    void wallpaperVersion.value;
    const mine = ++token; // only the latest load result is delivered
    void store.load(chatId).then((l) => {
      if (!live || mine !== token || key(l) === prev) return;
      prev = key(l);
      cb(l);
    });
  });
  return () => {
    live = false;
    off();
  };
}

// ---- feeds ----------------------------------------------------------------------------------------------------------

const wallpaperRows = (rows: readonly FeedRow[]): FeedRow[] => rows.filter((m) => m.kind === 'wallpaper' && m.state === 'ok' && m.seq !== null && m.body);

/**
 * Folds rows (ascending) into the shared slot of a DIRECT chat; clears my pending Apply when its own row is among them. `upTo`: a catch-up scan
 * covered the chat up to that seq. Rows of other kinds are ignored, so a whole `stored` batch can be passed in.
 */
async function apply(chatId: string, rows: readonly FeedRow[], upTo = 0): Promise<void> {
  const ws = wallpaperRows(rows);
  if (!isShareable(chatId) || (!ws.length && !upTo)) return;
  await store.updateShared(chatId, (h) => {
    let slot: Shared = h;
    let applied = false;
    for (const m of ws) {
      const r = fold(slot, { seq: m.seq as number, sender: m.senderUserId, body: m.body });
      slot = r.slot;
      applied ||= r.applied;
    }
    const pending = h.pending && ws.some((m) => m.clientMsgId === h.pending!.cmid && m.seq !== null) ? undefined : h.pending;
    const newUpTo = Math.max(slot.upTo, upTo);
    if (!applied && pending === h.pending && newUpTo === h.upTo) return null;
    const next: Shared = { ...slot, upTo: newUpTo };
    if (pending) next.pending = pending;
    else delete next.pending;
    if (applied) {
      // a shared photo is not on this device yet: the chat keeps showing the preset / default that was shared before it
      const before = h.wp.kind === 'photo' ? h.prev : h.wp;
      if (next.wp.kind === 'photo' && before?.kind === 'preset') next.prev = before;
      else delete next.prev;
    }
    return { h: next, clearLocal: applied };
  });
}

/** Engine `stored` batch (own + incoming, ascending). Group chats and rows of other kinds are ignored. */
export async function applyBatch(chatId: string, rows: readonly FeedRow[]): Promise<void> {
  hook();
  await apply(chatId, rows);
  if (wallpaperRows(rows).length) await ensurePhoto(chatId);
}

const scans = new Map<string, Promise<void>>();
/**
 * Layer mount: walks the stored history newest -> oldest back to `upTo` (cap CATCHUP_CAP rows), folds the wallpaper rows ascending and
 * records the new `upTo`. Re-running is harmless (the reducer is idempotent); older rows never override a newer value.
 */
export function catchUp(chatId: string): Promise<void> {
  let p = scans.get(chatId);
  if (!p) {
    p = scan(chatId)
      .catch(() => undefined)
      .finally(() => scans.delete(chatId));
    scans.set(chatId, p);
  }
  return p;
}
async function scan(chatId: string): Promise<void> {
  if (!isShareable(chatId)) return;
  hook();
  const lock = lockGeneration();
  await reconcile(chatId);
  const { upTo } = await store.getShared(chatId);
  const found: FeedRow[] = [];
  let page = await engine.loadLatest(chatId, PAGE);
  let newest = 0;
  let scanned = 0;
  for (;;) {
    const stored = page.messages.filter((m) => m.seq !== null);
    if (!stored.length) break;
    newest = Math.max(newest, stored[stored.length - 1]!.seq!);
    scanned += stored.length;
    found.push(...stored.filter((m) => m.kind === 'wallpaper'));
    const oldest = stored[0]!.seq!;
    // cap reached: rows below the window are skipped for good (upTo below is still set to the newest seq; ADR-007 cap)
    if (!page.hasMore || oldest <= upTo || scanned >= CATCHUP_CAP) break;
    page = await engine.loadBefore(chatId, oldest, PAGE);
  }
  if (lock !== lockGeneration()) return; // locked while scanning: nothing decrypted is kept
  found.sort((a, b) => a.seq! - b.seq!);
  await apply(chatId, found, newest);
  if (lock === lockGeneration()) await ensurePhoto(chatId);
}

// ---- receiving a shared photo: fetched ONCE, then kept sealed in the wallpaper store -----------------------------------

/** Photos I sent, by media id (memory only): the own row folded before my pending write landed must not trigger a download of my own upload. */
const own = new Map<string, Uint8Array>();
const flights = new Map<string, Promise<void>>();
/** Failed downloads: no new attempt for this media id before `until` (memory only; a reload tries again). */
const backoff = new Map<string, { mediaId: string; n: number; until: number }>();
export const BACKOFF_BASE_MS = 15_000;
export const BACKOFF_MAX_MS = 3_600_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
onLock(() => {
  own.clear();
  backoff.clear();
});
/** Test hook: forgets backoff and remembered own photos. */
export function resetPhotoState(): void {
  own.clear();
  backoff.clear();
}

/**
 * If the shared slot of a direct chat holds a photo whose bytes are not on this device yet, downloads, decrypts and verifies it (every chunk, the
 * size and the digest) and stores it sealed. Never throws; one download per chat at a time; failures (404 / 410 / network / bad bytes) are retried
 * on later calls with exponential backoff, and nothing else waits for it. Once stored it is never fetched again.
 */
export function ensurePhoto(chatId: string): Promise<void> {
  let p = flights.get(chatId);
  if (!p) {
    p = fetchShared(chatId)
      .catch(() => undefined)
      .finally(() => flights.delete(chatId));
    flights.set(chatId, p);
  }
  return p;
}
async function fetchShared(chatId: string): Promise<void> {
  if (!isShareable(chatId)) return;
  const h = await store.getShared(chatId);
  const ref = h.ref;
  if (h.wp.kind !== 'photo' || !ref) return;
  if (h.qid === ref.mediaId) return void own.delete(ref.mediaId); // already on this device: never fetched again
  const lock = lockGeneration();
  let bytes = own.get(ref.mediaId);
  if (!bytes) {
    const b = backoff.get(chatId);
    if (b && b.mediaId === ref.mediaId && Date.now() < b.until) return;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      // the size is checked here BEFORE any request (the decoder already refused larger values) and again while streaming
      if (!(ref.size >= 1 && ref.size <= WALLPAPER_PHOTO_MAX_BYTES)) throw new Error('size');
      const blob = await limited(() => fetchMediaBlob({ mediaId: ref.mediaId, key: ref.key, noncePrefix: ref.noncePrefix, ctSha256: ref.ctSha256, mime: 'image/jpeg', size: ref.size }, { signal: ctl.signal }));
      const got = new Uint8Array(await blob.arrayBuffer());
      if (got.length !== ref.size || !isJpeg(got)) throw new Error('not a jpeg');
      bytes = got;
      backoff.delete(chatId);
    } catch {
      const n = (b?.mediaId === ref.mediaId ? b.n : 0) + 1;
      backoff.set(chatId, { mediaId: ref.mediaId, n, until: Date.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (n - 1)) });
      return;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lock !== lockGeneration()) return; // locked while downloading: nothing decrypted is kept
  const photo = { mediaId: ref.mediaId, bytes };
  await store.updateShared(chatId, (cur) => (cur.ref?.mediaId === ref.mediaId && cur.qid !== ref.mediaId ? { h: cur, photo } : null)); // the slot may have moved on meanwhile
  own.delete(ref.mediaId);
}

// ---- my Apply (pending) -----------------------------------------------------------------------------------------------

let hooked: object | null = null;
/** Once per engine: outbox changes of my pending Apply (refused / discarded / stored) are noticed. */
function hook(): void {
  if (hooked === engine) return;
  hooked = engine;
  engine.subscribe((type, p) => {
    if (type !== 'messages') return;
    const e = p as { chatId: string; clientMsgIds: string[] };
    const cmid = store.pendingCmid(e.chatId);
    if (cmid && e.clientMsgIds.includes(cmid)) void reconcile(e.chatId).catch(() => undefined);
  });
}

/** Re-derives the state of my pending Apply from the engine: stored -> done, gone (discarded) -> dropped, 'failed' -> retry offered. */
export async function reconcile(chatId: string): Promise<void> {
  const cmid = store.pendingCmid(chatId) ?? (await store.getShared(chatId)).pending?.cmid;
  if (!cmid) return;
  const v = await engine.findMessage(chatId, cmid);
  if (v && v.seq === null) return store.setFailed(chatId, v.status === 'failed');
  if (v) return apply(chatId, [v]); // stored: fold it and clear pending
  await store.updateShared(chatId, (h) => (h.pending?.cmid === cmid ? { h: { ...h, pending: undefined } } : null)); // discarded
}

const chains = new Map<string, Promise<unknown>>();
const one = <T>(chatId: string, f: () => Promise<T>): Promise<T> => {
  const next = (chains.get(chatId) ?? Promise.resolve()).then(f, f);
  chains.set(chatId, next.catch(() => undefined));
  return next;
};
const errOf = (e: unknown): string => (e instanceof EngineError ? e.code : 'SEND_FAILED');

/**
 * "Apply for both". Direct chats, kind 'preset' | 'none' only. Nothing is sent when the shared value (or my queued Apply) already equals it.
 * Sets `pending` (shown until the row is stored) and queues ONE sealed `wallpaper` body through the outbox. A refusal (PASSIVE_TAB, CHAT_CLOSED,
 * KEY_CHANGE_BLOCKED...) changes nothing and comes back as {ok:false, error: <EngineError code>}.
 */
export function share(chatId: string, wp: Wallpaper): Promise<ShareResult> {
  return one(chatId, async () => {
    if (!isShareable(chatId)) return { ok: false, error: 'NOT_DIRECT' };
    if (wp.kind === 'photo') return { ok: false, error: 'PHOTO_NOT_SHARED' };
    hook();
    try {
      const w = sanitize(wp, false);
      await reconcile(chatId);
      const h = await store.getShared(chatId);
      if (sameWallpaper(sanitize(h.pending ? h.pending.wp : h.wp, false), w)) return h.pending && store.isFailed(chatId) ? await retry(chatId) : { ok: true };
      // at > everything this user has sent or had accepted (also from another device with a faster clock), so receivers never drop it
      const body = toBody(w, Math.max(h.sentAt, h.lastAt[engine.me.userId] ?? 0));
      const cmid = await engine.enqueueBody(chatId, body);
      try {
        await store.updateShared(chatId, (cur) => ({ h: { ...cur, sentAt: Math.max(cur.sentAt, body.at), pending: { wp: w, at: body.at, cmid } } }));
        await reconcile(chatId); // the ack / a refusal may already have happened
      } catch {
        /* the message IS queued (storage full / private mode): report ok, a retry would duplicate; the stored row reaches us via `stored` / catchUp */
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errOf(e) };
    }
  });
}

export interface PhotoShareOptions {
  /** aborting cancels the upload; nothing is sent */
  signal?: AbortSignal;
  /** upload progress 0..1 */
  onProgress?: (fraction: number) => void;
  makeJob?: (p: UploadParams) => UploadJob;
}

/**
 * "Apply for both" with a photo (already processed on this device: JPEG <= WALLPAPER_PHOTO_MAX_BYTES). The encrypted photo is uploaded FIRST; the
 * `wallpaper` body that points at it is queued only after the upload is complete, exactly once. A failed or canceled upload sends and changes
 * nothing ({ok:false, error: 'UPLOAD_<code>' | 'CANCELED' | ...}). My own copy of the bytes goes straight into the store (never downloaded).
 */
export function sharePhoto(chatId: string, wp: Wallpaper, jpeg: Uint8Array, o: PhotoShareOptions = {}): Promise<ShareResult> {
  return one(chatId, async () => {
    if (!isShareable(chatId)) return { ok: false, error: 'NOT_DIRECT' };
    const dim = sniffSize(jpeg);
    if (!isJpeg(jpeg) || !dim || dim.w > WALLPAPER_PHOTO_MAX_SIDE || dim.h > WALLPAPER_PHOTO_MAX_SIDE) return { ok: false, error: 'BAD_PHOTO' };
    if (o.signal?.aborted) return { ok: false, error: 'CANCELED' };
    hook();
    const key = randomBytes(32);
    const prefix = randomBytes(8);
    const mediaId = crypto.randomUUID();
    const params: UploadParams = { chatId, mediaId, key, prefix, blob: new Blob([jpeg as BlobPart], { type: 'image/jpeg' }) };
    const job = o.makeJob ? o.makeJob(params) : new UploadJob(params, browserUploadDeps());
    const offJob = job.subscribe(() => o.onProgress?.(job.progress));
    const abort = (): void => job.cancel();
    o.signal?.addEventListener('abort', abort, { once: true });
    try {
      const st = await job.start();
      if (st === 'canceled') return { ok: false, error: 'CANCELED' };
      if (st !== 'done' || !job.result) return { ok: false, error: `UPLOAD_${job.error ?? 'failed'}` };
      if (o.signal?.aborted) return { ok: false, error: 'CANCELED' };
      const ref: PhotoRef = { mediaId, key: toB64u(key), noncePrefix: toB64u(prefix), ctSha256: job.result.ctSha256, size: jpeg.length, w: dim.w, h: dim.h };
      await reconcile(chatId);
      const h = await store.getShared(chatId);
      const w = sanitize({ ...wp, kind: 'photo' }, true);
      const body = toPhotoBody(w, ref, Math.max(h.sentAt, h.lastAt[engine.me.userId] ?? 0));
      const back = decodeBody(encodeBody(body)); // the receiver's strict rules: never queue what the peer would refuse
      if (!back || back.t !== 'wallpaper' || back.kind !== 'photo') return { ok: false, error: 'BAD_PHOTO' };
      own.set(mediaId, jpeg);
      let cmid: string;
      try {
        cmid = await engine.enqueueBody(chatId, body);
      } catch (e) {
        own.delete(mediaId);
        return { ok: false, error: errOf(e) };
      }
      try {
        await store.updateShared(chatId, (cur) => ({
          h: { ...cur, sentAt: Math.max(cur.sentAt, body.at), pending: { wp: { ...w, id: '', pattern: false }, at: body.at, cmid, ref } },
          photo: { mediaId, bytes: jpeg },
        }));
        await reconcile(chatId);
      } catch {
        /* the message IS queued (storage full / private mode): report ok; the stored row reaches us via `stored` / catchUp (own bytes are in memory) */
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errOf(e) };
    } finally {
      offJob();
      o.signal?.removeEventListener('abort', abort);
    }
  });
}

/** Re-queues my refused Apply (`Loaded.pending.failed`). */
export async function retry(chatId: string): Promise<ShareResult> {
  const cmid = store.pendingCmid(chatId) ?? (await store.getShared(chatId)).pending?.cmid;
  if (!cmid) return { ok: false, error: 'NO_PENDING' };
  try {
    await engine.retrySend(cmid);
    store.setFailed(chatId, false);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errOf(e) };
  }
}
