import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLockCleanup } from '../../app/lockCleanup';
import { setEngineForTests } from '../../app/state';
import { EngineError, type Engine } from '../../engine';
import { MediaError } from '../../media/errors';
import type { UploadJob, UploadParams } from '../../media/upload';
import { MEDIA_ID, fakeJpeg, photoWire, refOf } from './jpeg.testutil';
import { NONE, type Wallpaper } from './model';
import { WallpaperStore, type Sealer } from './store';

const h = vi.hoisted(() => ({ store: null as unknown as WallpaperStore, fetchBlob: null as unknown as ReturnType<typeof vi.fn> }));
vi.mock('../media/net', () => ({ fetchMediaBlob: (...a: unknown[]) => (h.fetchBlob as unknown as (...x: unknown[]) => unknown)(...a), limited: <T,>(f: () => Promise<T>) => f() }));
vi.mock('./instance', () => ({
  get wallpapers() {
    return h.store;
  },
}));
const sync = await import('./sync');

const xor: Sealer = {
  async seal(label, plain) {
    const l = new TextEncoder().encode(label);
    return new Uint8Array([l.length, ...l, ...plain.map((v) => v ^ 7)]);
  },
  async open(label, blob) {
    const n = blob[0]!;
    if (new TextDecoder().decode(blob.subarray(1, 1 + n)) !== label) throw new Error('AUTH_FAILED');
    return blob.subarray(1 + n).map((v) => v ^ 7);
  },
};

interface Row {
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  kind: string;
  state: string;
  body: unknown;
  status?: string;
}
const wb = (id: string, at: number, kind = 'preset') => ({ v: 1, t: 'wallpaper', kind, id: kind === 'none' ? '' : id, blur: 10, dim: 20, pattern: true, at });
const wrow = (seq: number, sender: string, id: string, at: number, cm = `c${seq}`): Row => ({ seq, clientMsgId: cm, senderUserId: sender, kind: 'wallpaper', state: 'ok', body: wb(id, at) });
const text = (seq: number): Row => ({ seq, clientMsgId: `t${seq}`, senderUserId: 'peer', kind: 'text', state: 'ok', body: { t: 'text', text: 'hi' } });
const sky: Wallpaper = { kind: 'preset', id: 'sky', blur: 10, dim: 20, pattern: true };
const mint: Wallpaper = { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true };
const photo: Wallpaper = { kind: 'photo', id: '', blur: 0, dim: 0, pattern: false };

let idb: IDBFactory;
let hist: Row[];
let outbox: Row[];
let listener: ((t: string, p: unknown) => void) | undefined;
let kinds: Record<string, 'direct' | 'group'>;
let enqueue: ReturnType<typeof vi.fn>;
let retrySend: ReturnType<typeof vi.fn>;
let loadBeforeCalls: number;
let nextCm: number;

beforeEach(() => {
  idb = new IDBFactory();
  h.fetchBlob = vi.fn();
  sync.resetPhotoState();
  h.store = new WallpaperStore(xor, () => idb);
  hist = [];
  outbox = [];
  kinds = { d: 'direct', g: 'group' };
  loadBeforeCalls = 0;
  nextCm = 1;
  enqueue = vi.fn(async (_chat: string, body: unknown) => {
    const cm = `cm${nextCm++}`;
    outbox.push({ seq: null, clientMsgId: cm, senderUserId: 'me', kind: 'wallpaper', state: 'ok', body, status: 'pending' });
    return cm;
  });
  retrySend = vi.fn(async () => undefined);
  const page = (rows: Row[], n: number, all: Row[]) => ({ messages: [...rows.slice(-n), ...outbox], hasMore: rows.length > n && all.length > 0 });
  setEngineForTests({
    me: { userId: 'me' },
    getChat: (id: string) => (kinds[id] ? { kind: kinds[id], members: [{ userId: 'me', self: true, name: 'Me' }, { userId: 'peer', self: false, name: 'Pat' }] } : undefined),
    loadLatest: async (_c: string, n: number) => page(hist, n, hist),
    loadBefore: async (_c: string, before: number, n: number) => {
      loadBeforeCalls++;
      return page(hist.filter((r) => r.seq! < before), n, hist);
    },
    findMessage: async (_c: string, cm: string) => [...hist, ...outbox].find((r) => r.clientMsgId === cm) ?? null,
    enqueueBody: enqueue,
    retrySend,
    subscribe: (l: typeof listener) => ((listener = l), () => undefined),
  } as unknown as Engine);
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('applyBatch (the `stored` feed)', () => {
  it('a peer row becomes the shared value; lower seqs arriving later do not regress it', async () => {
    await sync.applyBatch('d', [wrow(5, 'peer', 'mint', 100)]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'mint' } });
    await sync.applyBatch('d', [wrow(3, 'peer', 'sky', 50), wrow(5, 'peer', 'sky', 100)]); // older page / replay
    expect((await sync.load('d')).wp.id).toBe('mint');
    await sync.applyBatch('d', [wrow(6, 'peer', 'sand', 200)]);
    expect((await sync.load('d')).wp.id).toBe('sand');
  });
  it('group chats and unknown chats are ignored entirely (nothing written)', async () => {
    const spy = vi.spyOn(h.store, 'updateShared');
    await sync.applyBatch('g', [wrow(1, 'peer', 'sky', 1)]);
    await sync.applyBatch('nope', [wrow(1, 'peer', 'sky', 1)]);
    expect(spy).not.toHaveBeenCalled();
    expect((await sync.load('g')).source).toBe('none');
  });
  it('batches without a wallpaper row (or with undecrypted ones) cause no write', async () => {
    const spy = vi.spyOn(h.store, 'updateShared');
    await sync.applyBatch('d', [text(1), text(2), { ...wrow(3, 'peer', 'sky', 1), state: 'pending-decrypt' }]);
    expect(spy).not.toHaveBeenCalled();
  });
  it('an accepted row (from either person) clears my local override and deletes its photo; a stale one does not', async () => {
    await sync.applyBatch('d', [wrow(2, 'peer', 'mint', 100)]);
    await sync.setLocal('d', photo, new Uint8Array([1, 2, 3]));
    expect((await sync.load('d')).source).toBe('local');
    await sync.applyBatch('d', [wrow(1, 'peer', 'sky', 50)]); // older seq: ignored, override stays
    expect((await sync.load('d')).source).toBe('local');
    await sync.applyBatch('d', [wrow(3, 'me', 'sky', 300)]); // my own row on another device / my Apply
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
    expect((await sync.load('d')).url).toBeUndefined();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });
  it('a malformed or hostile body is ignored by the reducer', async () => {
    await sync.applyBatch('d', [{ ...wrow(1, 'peer', 'sky', 1), body: { t: 'wallpaper', kind: 'preset', id: 'javascript:1', at: 'x' } }]);
    expect((await sync.load('d')).source).toBe('none');
  });
});

describe('share()', () => {
  it('direct chat: sends ONE sealed-body wallpaper through the engine, shows it as pending, and nothing else leaves the device', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    expect(await sync.share('d', sky)).toEqual({ ok: true });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith('d', { v: 1, t: 'wallpaper', kind: 'preset', id: 'sky', blur: 10, dim: 20, pattern: true, at: 1000 });
    expect(await sync.load('d')).toMatchObject({ source: 'pending', wp: { id: 'sky' }, pending: { cmid: 'cm1', failed: false } });
    expect(f).not.toHaveBeenCalled();
  });
  it('no-op (ok, nothing sent) when the shared value or my queued Apply already equals it', async () => {
    await sync.applyBatch('d', [wrow(1, 'peer', 'sky', 1)]);
    expect(await sync.share('d', { ...sky })).toEqual({ ok: true });
    expect(await sync.share('d', NONE)).toEqual({ ok: true }); // changes to default: sends
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await sync.share('d', NONE)).toEqual({ ok: true }); // queued Apply of none: no-op
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
  it('default/none with nothing shared yet is a no-op', async () => {
    expect(await sync.share('d', NONE)).toEqual({ ok: true });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('refuses groups, unknown chats and photos without calling the engine', async () => {
    expect(await sync.share('g', sky)).toEqual({ ok: false, error: 'NOT_DIRECT' });
    expect(await sync.share('nope', sky)).toEqual({ ok: false, error: 'NOT_DIRECT' });
    expect(await sync.share('d', photo)).toEqual({ ok: false, error: 'PHOTO_NOT_SHARED' });
    expect(sync.isShareable('d')).toBe(true);
    expect(sync.isShareable('g')).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('PASSIVE_TAB (and any refusal): error result, nothing changes', async () => {
    enqueue.mockRejectedValueOnce(new EngineError('PASSIVE_TAB'));
    expect(await sync.share('d', sky)).toEqual({ ok: false, error: 'PASSIVE_TAB' });
    expect(await sync.load('d')).toMatchObject({ source: 'none' });
    expect((await h.store.getShared('d')).sentAt).toBe(0);
    enqueue.mockRejectedValueOnce(new Error('boom'));
    expect(await sync.share('d', sky)).toEqual({ ok: false, error: 'SEND_FAILED' });
  });
  it('`at` rises strictly: stuck clock, backwards clock, and my other device\'s later row', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    await sync.share('d', sky);
    await sync.share('d', mint);
    vi.spyOn(Date, 'now').mockReturnValue(10);
    await sync.share('d', sky);
    const ats = enqueue.mock.calls.map((c) => (c[1] as { at: number }).at);
    expect(ats).toEqual([5000, 5001, 5002]);
    await sync.applyBatch('d', [wrow(9, 'me', 'sand', 9000, 'other-device')]);
    await sync.share('d', mint);
    expect((enqueue.mock.calls[3]![1] as { at: number }).at).toBe(9001);
  });
  it('pending lifecycle: queued -> stored (own row) clears pending and the override; the shared value replaces it', async () => {
    await sync.setLocal('d', { ...mint, id: 'dusk' });
    await sync.share('d', sky);
    expect((await sync.load('d')).source).toBe('local'); // override still wins until the row is stored
    const own = { ...outbox[0]!, seq: 7 };
    outbox = [];
    hist.push(own);
    await sync.applyBatch('d', [own]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
    expect((await sync.load('d')).pending).toBeUndefined();
    expect(h.store.pendingCmid('d')).toBeUndefined();
  });
  it('enqueue succeeded but the slot write fails: still ok (no duplicate on retry), the stored row reconciles later', async () => {
    const spy = vi.spyOn(h.store, 'updateShared').mockRejectedValueOnce(new Error('QuotaExceeded'));
    expect(await sync.share('d', sky)).toEqual({ ok: true });
    expect(enqueue).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    await sync.applyBatch('d', [{ ...outbox[0]!, seq: 2 }]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
  });
  it('an own row that loses to a newer one is dropped by the reducer; the line shows the effective (shared) value, not the draft', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10); // lagging clock
    await sync.share('d', sky);
    await sync.applyBatch('d', [wrow(5, 'peer', 'sand', 50), { ...outbox[0]!, seq: 6 }]); // mine arrives with seq 6 but at 10 > lastAt[me]=-1: applies
    expect((await sync.load('d')).wp.id).toBe('sky');
    await sync.share('d', mint);
    const mine = { ...outbox[1]!, seq: 7, body: { ...(outbox[1]!.body as object), at: 1 } }; // stale `at` (e.g. late retry)
    await sync.applyBatch('d', [mine]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
    expect((await sync.load('d')).pending).toBeUndefined();
  });
  it('stored before pending was recorded (fast ack): reconcile clears it', async () => {
    enqueue.mockImplementationOnce(async (_c: string, body: unknown) => {
      hist.push({ seq: 4, clientMsgId: 'fast', senderUserId: 'me', kind: 'wallpaper', state: 'ok', body });
      return 'fast';
    });
    await sync.share('d', sky);
    const l = await sync.load('d');
    expect(l.pending).toBeUndefined();
    expect(l).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
  });
  it('failed -> "tap to retry" -> retrySend; discarded -> pending dropped', async () => {
    await sync.share('d', sky);
    outbox[0]!.status = 'failed';
    listener!('messages', { chatId: 'd', change: 'updated', seqs: [], clientMsgIds: ['cm1'] });
    await vi.waitFor(async () => expect((await sync.load('d')).pending).toEqual({ cmid: 'cm1', failed: true }));
    expect(await sync.share('d', sky)).toEqual({ ok: true }); // same value while failed = retry
    expect(retrySend).toHaveBeenCalledWith('cm1');
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect((await sync.load('d')).pending?.failed).toBe(false);
    outbox[0]!.status = 'failed';
    listener!('messages', { chatId: 'd', change: 'updated', seqs: [], clientMsgIds: ['cm1'] });
    await vi.waitFor(async () => expect((await sync.load('d')).pending?.failed).toBe(true));
    retrySend.mockRejectedValueOnce(new EngineError('PASSIVE_TAB'));
    expect(await sync.retry('d')).toEqual({ ok: false, error: 'PASSIVE_TAB' });
    outbox = []; // discardFailed removed it
    listener!('messages', { chatId: 'd', change: 'updated', seqs: [], clientMsgIds: ['cm1'] });
    await vi.waitFor(async () => expect(await sync.load('d')).toMatchObject({ source: 'none' }));
    expect((await sync.load('d')).pending).toBeUndefined();
    expect(await sync.retry('d')).toEqual({ ok: false, error: 'NO_PENDING' });
  });
  it('events of other messages or chats do not touch the pending state', async () => {
    await sync.share('d', sky);
    const spy = vi.spyOn(h.store, 'setFailed');
    listener!('messages', { chatId: 'd', change: 'added', seqs: [3], clientMsgIds: ['other'] });
    listener!('messages', { chatId: 'x', change: 'updated', seqs: [], clientMsgIds: ['cm1'] });
    listener!('chats', { chatIds: ['d'] });
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('local override API', () => {
  it('setLocal / clearLocal act on the override only; the shared value stays', async () => {
    await sync.applyBatch('d', [wrow(1, 'peer', 'sky', 1)]);
    await sync.setLocal('d', { ...mint, id: 'dusk' });
    expect(await sync.load('d')).toMatchObject({ source: 'local', wp: { id: 'dusk' } });
    await sync.clearLocal('d');
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
  });
  it('subscribe: runs at once, then only when this chat\'s effective value changes', async () => {
    const cb = vi.fn();
    const off = sync.subscribe('d', cb);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledTimes(1));
    expect(cb.mock.calls[0]![0].source).toBe('none');
    await sync.applyBatch('d', [wrow(1, 'peer', 'sky', 1)]);
    await vi.waitFor(() => expect(cb).toHaveBeenCalledTimes(2));
    expect(cb.mock.calls[1]![0]).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
    await sync.setLocal('other', sky); // another chat: no callback
    await new Promise((r) => setTimeout(r, 20));
    expect(cb).toHaveBeenCalledTimes(2);
    off();
    await sync.applyBatch('d', [wrow(2, 'peer', 'mint', 2)]);
    await new Promise((r) => setTimeout(r, 20));
    expect(cb).toHaveBeenCalledTimes(2);
  });
  it('subscribe: a stale load that resolves after a fresher one is not delivered', async () => {
    const cb = vi.fn();
    const real = h.store.load.bind(h.store);
    const slow = real('d');
    let n = 0;
    let free!: () => void;
    const gate = new Promise<void>((r) => (free = r));
    vi.spyOn(h.store, 'load').mockImplementation(async (c: string) => {
      const mine = ++n;
      if (mine === 1) {
        await gate;
        return { wp: { ...sky }, source: 'local' as const };
      }
      return real(c);
    });
    void slow;
    const off = sync.subscribe('d', cb); // load #1 (stale, blocked)
    await sync.setLocal('d', mint); // bumps the version: load #2
    await vi.waitFor(() => expect(cb).toHaveBeenCalledTimes(1));
    free();
    await new Promise((r) => setTimeout(r, 20));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]![0].wp.id).toBe('mint');
    off();
  });
  it('senderLabel: null for me, the member name for the other person, empty when unknown', () => {
    expect(sync.senderLabel('d', 'me')).toBeNull();
    expect(sync.senderLabel('d', 'peer')).toBe('Pat');
    expect(sync.senderLabel('d', 'stranger')).toBe('');
  });
});

describe('catchUp (Layer mount)', () => {
  const fill = (n: number, special: Record<number, Row>): void => {
    hist = Array.from({ length: n }, (_, i) => special[i + 1] ?? text(i + 1));
  };
  it('walks several pages back to the last wallpaper row and folds ascending (newest wins)', async () => {
    fill(700, { 40: wrow(40, 'peer', 'sky', 10), 300: wrow(300, 'me', 'mint', 20), 301: wrow(301, 'peer', 'sand', 30) });
    await sync.catchUp('d');
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sand' } });
    expect(loadBeforeCalls).toBeGreaterThanOrEqual(2);
    expect((await h.store.getShared('d')).upTo).toBe(700);
  });
  it('a second scan stops at upTo (no re-walk of old pages)', async () => {
    fill(700, { 40: wrow(40, 'peer', 'sky', 10) });
    await sync.catchUp('d');
    const calls = loadBeforeCalls;
    hist.push(text(701), wrow(702, 'peer', 'mint', 99));
    await sync.catchUp('d');
    expect(loadBeforeCalls).toBe(calls); // everything above upTo fit in the newest page
    expect(await sync.load('d')).toMatchObject({ wp: { id: 'mint' } });
    expect((await h.store.getShared('d')).upTo).toBe(702);
  });
  it('is capped at 2000 rows: older rows are not read, newer ones are, upTo is still set', async () => {
    fill(5000, { 100: wrow(100, 'peer', 'sky', 1), 2500: wrow(2500, 'peer', 'mint', 2), 3500: wrow(3500, 'peer', 'sand', 3) });
    await sync.catchUp('d');
    expect((await sync.load('d')).wp.id).toBe('sand');
    const s = await h.store.getShared('d');
    expect(s.upTo).toBe(5000);
    expect(loadBeforeCalls).toBeLessThanOrEqual(2000 / 250);
    hist[3499] = text(3500);
    h.store = new WallpaperStore(xor, () => new IDBFactory());
    await sync.catchUp('d');
    expect((await sync.load('d')).source).toBe('none'); // seqs 100 and 2500 lie beyond the cap
  });
  it('older rows cannot regress a value a live `stored` event already set', async () => {
    fill(50, { 10: wrow(10, 'peer', 'sky', 1) });
    await sync.applyBatch('d', [wrow(60, 'peer', 'mint', 5)]);
    await sync.catchUp('d');
    expect((await sync.load('d')).wp.id).toBe('mint');
  });
  it('clears my pending Apply that was stored while the app was closed', async () => {
    await sync.share('d', sky);
    hist.push({ ...outbox[0]!, seq: 3, status: undefined });
    outbox = [];
    await sync.catchUp('d');
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { id: 'sky' } });
    expect((await sync.load('d')).pending).toBeUndefined();
  });
  it('group chats are not scanned', async () => {
    fill(10, { 5: wrow(5, 'peer', 'sky', 1) });
    const spy = vi.spyOn(h.store, 'updateShared');
    await sync.catchUp('g');
    expect(spy).not.toHaveBeenCalled();
    expect((await sync.load('g')).source).toBe('none');
  });
  it('lock while scanning: the result is dropped, nothing is stored', async () => {
    fill(10, { 5: wrow(5, 'peer', 'sky', 1) });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const eng = (await import('../../app/state')).engine as unknown as { loadLatest: (c: string, n: number) => Promise<unknown> };
    const real = eng.loadLatest;
    eng.loadLatest = async (c, n) => {
      await gate;
      return real(c, n);
    };
    const p = sync.catchUp('d');
    await new Promise((r) => setTimeout(r, 10));
    runLockCleanup();
    release();
    await p;
    expect((await h.store.getShared('d')).seq).toBe(-1);
  });
  it('concurrent mounts share one scan', async () => {
    fill(10, {});
    const spy = vi.spyOn((await import('../../app/state')).engine as unknown as { loadLatest: () => Promise<unknown> }, 'loadLatest');
    await Promise.all([sync.catchUp('d'), sync.catchUp('d')]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

// ---- shared photo (ADR-007 update 2026-12-10) -------------------------------------------------------------------------------

const prow = (seq: number, sender: string, at: number, o: Record<string, unknown> = {}, cm = `c${seq}`): Row => ({ seq, clientMsgId: cm, senderUserId: sender, kind: 'wallpaper', state: 'ok', body: photoWire(at, o) });
const asBlob = (b: Uint8Array): Blob => new Blob([b as BlobPart], { type: 'image/jpeg' });
const jpg = fakeJpeg(800, 600, 60);
const ref = refOf({ size: jpg.length });
const photoRow = (seq: number, sender = 'peer', at = 100 + seq, o: Record<string, unknown> = {}): Row => prow(seq, sender, at, { size: jpg.length, ...o });

describe('receiving a shared photo', () => {
  it('downloads once, verifies, stores it sealed and shows it; later mounts / reloads / repeated batches never fetch again', async () => {
    h.fetchBlob.mockResolvedValue(asBlob(jpg));
    await sync.applyBatch('d', [photoRow(5)]);
    expect(h.fetchBlob).toHaveBeenCalledTimes(1);
    expect(h.fetchBlob.mock.calls[0]![0]).toMatchObject({ mediaId: MEDIA_ID, key: ref.key, noncePrefix: ref.noncePrefix, ctSha256: ref.ctSha256, mime: 'image/jpeg', size: jpg.length });
    const l = await sync.load('d');
    expect(l).toMatchObject({ source: 'shared', wp: { kind: 'photo' } });
    expect(l.url).toBeTruthy();
    hist = [photoRow(5)];
    await sync.applyBatch('d', [photoRow(5)]);
    await sync.catchUp('d');
    h.store = new WallpaperStore(xor, () => idb); // a reload: new store instance over the same database
    await sync.catchUp('d');
    expect((await sync.load('d')).url).toBeTruthy();
    expect(h.fetchBlob).toHaveBeenCalledTimes(1);
  });
  it('the size is checked BEFORE downloading: a reference above the cap (or malformed) never reaches the network', async () => {
    await sync.applyBatch('d', [photoRow(5, 'peer', 100, { size: 1_200_001 })]);
    await sync.applyBatch('d', [photoRow(6, 'peer', 101, { mediaId: '../../x' })]);
    expect(h.fetchBlob).not.toHaveBeenCalled();
    expect((await sync.load('d')).wp.kind).toBe('none');
  });
  it('bad bytes are rejected and never shown: not a JPEG, wrong length, truncated', async () => {
    const png = new Uint8Array(jpg.length).fill(7);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    for (const bad of [png, jpg.subarray(0, jpg.length - 3), new Uint8Array([...jpg, 1, 2])]) {
      sync.resetPhotoState();
      h.store = new WallpaperStore(xor, () => new IDBFactory());
      h.fetchBlob.mockResolvedValueOnce(asBlob(bad));
      await sync.applyBatch('d', [photoRow(5)]);
      expect(await h.store.photoBytes('d')).toBeUndefined();
      expect((await sync.load('d')).url).toBeUndefined();
    }
  });
  it.each([
    ['digest / tag failure', new MediaError('corrupt')],
    ['404 not uploaded / purged', new MediaError('not_found', true)],
    ['410 expired', new MediaError('expired')],
    ['network', new MediaError('network', true)],
  ])('%s: nothing changes, the previous background stays, and it is retried later with backoff', async (_n, err) => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await sync.applyBatch('d', [wrow(2, 'peer', 'mint', 50)]);
    h.fetchBlob.mockRejectedValueOnce(err);
    await sync.applyBatch('d', [photoRow(5)]);
    expect(h.fetchBlob).toHaveBeenCalledTimes(1);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { kind: 'preset', id: 'mint' } }); // previous stays
    await sync.catchUp('d'); // too early: no new request
    expect(h.fetchBlob).toHaveBeenCalledTimes(1);
    now += sync.BACKOFF_BASE_MS + 1;
    h.fetchBlob.mockResolvedValueOnce(asBlob(jpg));
    await sync.catchUp('d');
    expect(h.fetchBlob).toHaveBeenCalledTimes(2);
    expect(await sync.load('d')).toMatchObject({ wp: { kind: 'photo' } });
    expect((await sync.load('d')).url).toBeTruthy();
  });
  it('the backoff grows with every failure and is capped', async () => {
    let now = 1;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    h.fetchBlob.mockRejectedValue(new MediaError('not_found', true));
    await sync.applyBatch('d', [photoRow(5)]);
    now += sync.BACKOFF_BASE_MS + 1;
    await sync.catchUp('d');
    expect(h.fetchBlob).toHaveBeenCalledTimes(2);
    now += sync.BACKOFF_BASE_MS + 1; // the second wait is twice as long
    await sync.catchUp('d');
    expect(h.fetchBlob).toHaveBeenCalledTimes(2);
    now += sync.BACKOFF_BASE_MS;
    await sync.catchUp('d');
    expect(h.fetchBlob).toHaveBeenCalledTimes(3);
  });
  it('group chat photo rows are ignored: no download, no state', async () => {
    await sync.applyBatch('g', [photoRow(5)]);
    expect(h.fetchBlob).not.toHaveBeenCalled();
    expect((await sync.load('g')).source).toBe('none');
  });
  it('a newer shared photo clears my local override and photo, like a preset', async () => {
    await h.store.save('d', { kind: 'photo', id: '', blur: 0, dim: 0, pattern: false }, new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]));
    h.fetchBlob.mockResolvedValue(asBlob(jpg));
    await sync.applyBatch('d', [photoRow(5)]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { kind: 'photo' } });
    expect(Array.from((await h.store.photoBytes('d'))!)).toEqual(Array.from(jpg)); // the shared one, not my old local photo
  });
  it('a newer preset / none replaces the shared photo and frees its bytes; a stale photo row does not come back', async () => {
    h.fetchBlob.mockResolvedValue(asBlob(jpg));
    await sync.applyBatch('d', [photoRow(5)]);
    await sync.applyBatch('d', [wrow(6, 'peer', 'sky', 500)]);
    expect(await h.store.photoBytes('d')).toBeUndefined();
    expect(await sync.load('d')).toMatchObject({ wp: { kind: 'preset', id: 'sky' } });
    await sync.applyBatch('d', [photoRow(5)]);
    expect(h.fetchBlob).toHaveBeenCalledTimes(1);
  });
  it('a second photo replaces the first: new download, old bytes gone', async () => {
    const jpg2 = fakeJpeg(640, 480, 90);
    h.fetchBlob.mockResolvedValueOnce(asBlob(jpg)).mockResolvedValueOnce(asBlob(jpg2));
    await sync.applyBatch('d', [photoRow(5)]);
    await sync.applyBatch('d', [photoRow(6, 'peer', 200, { mediaId: '223e4567-e89b-42d3-a456-426614174000', size: jpg2.length })]);
    expect(h.fetchBlob).toHaveBeenCalledTimes(2);
    expect(Array.from((await h.store.photoBytes('d'))!)).toEqual(Array.from(jpg2));
  });
  it('a lock during the download keeps nothing; the slot moving on during the download drops the bytes', async () => {
    let release!: () => void;
    h.fetchBlob.mockImplementationOnce(() => new Promise<Blob>((r) => (release = () => r(asBlob(jpg)))));
    const p = sync.applyBatch('d', [photoRow(5)]);
    await vi.waitFor(() => expect(h.fetchBlob).toHaveBeenCalledTimes(1));
    runLockCleanup();
    release();
    await p;
    expect(await h.store.photoBytes('d')).toBeUndefined();

    sync.resetPhotoState();
    h.fetchBlob.mockImplementationOnce(() => new Promise<Blob>((r) => (release = () => r(asBlob(jpg)))));
    const p2 = sync.applyBatch('d', [photoRow(7, 'peer', 300)]);
    await vi.waitFor(() => expect(h.fetchBlob).toHaveBeenCalledTimes(2));
    await h.store.updateShared('d', (cur) => ({ h: { ...cur, wp: { kind: 'none', id: '', blur: 0, dim: 0, pattern: false }, ref: undefined, seq: 9 } })); // a preset / none won meanwhile
    release();
    await p2;
    expect(await h.store.photoBytes('d')).toBeUndefined();
  });
});

describe('sharing a photo for both', () => {
  const ud = { mediaId: '', calls: [] as UploadParams[], order: [] as string[] };
  const job = (o: { end?: 'done' | 'failed'; error?: string; hold?: Promise<void> } = {}) => (p: UploadParams): UploadJob => {
    ud.calls.push(p);
    const subs = new Set<() => void>();
    let finish!: () => void;
    const j = {
      state: 'queued',
      progress: 0,
      result: undefined as undefined | { ctSha256: string; ctSize: number },
      error: undefined as string | undefined,
      subscribe: (cb: () => void) => (subs.add(cb), () => subs.delete(cb)),
      start: async () => {
        ud.order.push('upload');
        j.state = 'uploading';
        await Promise.race([o.hold ?? Promise.resolve(), new Promise<void>((r) => (finish = r))]);
        if (j.state === 'canceled') return 'canceled';
        j.state = o.end ?? 'done';
        if (j.state === 'done') {
          j.result = { ctSha256: 'D'.repeat(43), ctSize: p.blob.size + 32 };
          j.progress = 1;
        } else j.error = o.error ?? 'server';
        subs.forEach((f) => f());
        return j.state;
      },
      cancel: () => {
        j.state = 'canceled';
        finish?.();
      },
    };
    return j as unknown as UploadJob;
  };
  const wp: Wallpaper = { kind: 'photo', id: '', blur: 10, dim: 20, pattern: false };
  beforeEach(() => {
    ud.calls = [];
    ud.order = [];
    enqueue.mockImplementation(async (_c: string, body: unknown) => {
      ud.order.push('enqueue');
      const cm = `cm${nextCm++}`;
      outbox.push({ seq: null, clientMsgId: cm, senderUserId: 'me', kind: 'wallpaper', state: 'ok', body, status: 'pending' });
      return cm;
    });
  });

  it('uploads FIRST, then enqueues the photo body exactly once; my own bytes are kept without a download', async () => {
    const progress: number[] = [];
    const r = await sync.sharePhoto('d', wp, jpg, { makeJob: job(), onProgress: (f) => progress.push(f) });
    expect(r).toEqual({ ok: true });
    expect(ud.order).toEqual(['upload', 'enqueue']);
    expect(enqueue).toHaveBeenCalledTimes(1);
    const up = ud.calls[0]!;
    expect(up.chatId).toBe('d');
    expect(up.key).toHaveLength(32);
    expect(up.prefix).toHaveLength(8);
    expect(up.blob.size).toBe(jpg.length);
    expect(up.mediaId).toMatch(/^[0-9a-f-]{36}$/);
    const body = enqueue.mock.calls[0]![1] as Record<string, unknown>;
    expect(body).toMatchObject({ v: 1, t: 'wallpaper', kind: 'photo', id: '', blur: 10, dim: 20, pattern: false, mime: 'image/jpeg', size: jpg.length, w: 800, h: 600, mediaId: up.mediaId, ctSha256: 'D'.repeat(43) });
    expect(progress.at(-1)).toBe(1);
    expect(await sync.load('d')).toMatchObject({ source: 'pending', wp: { kind: 'photo' }, pending: { cmid: 'cm1' } });
    expect((await sync.load('d')).url).toBeTruthy();
    // the row comes back through `stored`: folded, pending cleared, bytes stay, nothing is downloaded
    const own: Row = { seq: 8, clientMsgId: 'cm1', senderUserId: 'me', kind: 'wallpaper', state: 'ok', body };
    hist.push(own);
    outbox.length = 0;
    await sync.applyBatch('d', [own]);
    expect(await sync.load('d')).toMatchObject({ source: 'shared', wp: { kind: 'photo' } });
    expect((await sync.load('d')).pending).toBeUndefined();
    expect((await sync.load('d')).url).toBeTruthy();
    expect(h.fetchBlob).not.toHaveBeenCalled();
  });
  it('a failed upload sends nothing and changes nothing (also keeps my local override)', async () => {
    await h.store.save('d', { kind: 'preset', id: 'mint', blur: 0, dim: 0, pattern: true });
    const r = await sync.sharePhoto('d', wp, jpg, { makeJob: job({ end: 'failed', error: 'quota' }) });
    expect(r).toEqual({ ok: false, error: 'UPLOAD_quota' });
    expect(enqueue).not.toHaveBeenCalled();
    expect(await sync.load('d')).toMatchObject({ source: 'local', wp: { id: 'mint' } });
    expect((await h.store.getShared('d')).pending).toBeUndefined();
    expect(await h.store.photoBytes('d')).toBeUndefined();
    // retry (a fresh Apply) works and uses a fresh media id
    const again = await sync.sharePhoto('d', wp, jpg, { makeJob: job() });
    expect(again).toEqual({ ok: true });
    expect(ud.calls[1]!.mediaId).not.toBe(ud.calls[0]!.mediaId);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
  it('canceling (abort signal) stops the upload and sends nothing', async () => {
    const ctl = new AbortController();
    const p = sync.sharePhoto('d', wp, jpg, { makeJob: job({ hold: new Promise(() => undefined) }), signal: ctl.signal });
    await vi.waitFor(() => expect(ud.order).toEqual(['upload']));
    ctl.abort();
    expect(await p).toEqual({ ok: false, error: 'CANCELED' });
    expect(enqueue).not.toHaveBeenCalled();
    expect((await sync.load('d')).source).toBe('none');
    expect(await sync.sharePhoto('d', wp, jpg, { makeJob: job(), signal: ctl.signal })).toEqual({ ok: false, error: 'CANCELED' }); // already aborted: not even started
  });
  it('refuses groups, non-JPEG, oversized and huge-dimension input before uploading anything', async () => {
    expect(await sync.sharePhoto('g', wp, jpg, { makeJob: job() })).toEqual({ ok: false, error: 'NOT_DIRECT' });
    const png = new Uint8Array(100);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    expect(await sync.sharePhoto('d', wp, png, { makeJob: job() })).toEqual({ ok: false, error: 'BAD_PHOTO' });
    expect(await sync.sharePhoto('d', wp, fakeJpeg(800, 600, 1_200_001), { makeJob: job() })).toEqual({ ok: false, error: 'BAD_PHOTO' });
    expect(await sync.sharePhoto('d', wp, fakeJpeg(9000, 600), { makeJob: job() })).toEqual({ ok: false, error: 'BAD_PHOTO' });
    expect(ud.calls).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('an engine refusal after the upload (passive tab) reports the code and leaves no pending state or bytes', async () => {
    enqueue.mockRejectedValueOnce(new EngineError('PASSIVE_TAB'));
    expect(await sync.sharePhoto('d', wp, jpg, { makeJob: job() })).toEqual({ ok: false, error: 'PASSIVE_TAB' });
    expect((await h.store.getShared('d')).pending).toBeUndefined();
    expect(await h.store.photoBytes('d')).toBeUndefined();
  });
  it('the old `share` still refuses photos (they go through sharePhoto)', async () => {
    expect(await sync.share('d', wp)).toEqual({ ok: false, error: 'PHOTO_NOT_SHARED' });
  });
});
