import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLockCleanup } from '../../app/lockCleanup';
import { setEngineForTests } from '../../app/state';
import { EngineError, type Engine } from '../../engine';
import { NONE, type Wallpaper } from './model';
import { WallpaperStore, type Sealer } from './store';

const h = vi.hoisted(() => ({ store: null as unknown as WallpaperStore }));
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

let hist: Row[];
let outbox: Row[];
let listener: ((t: string, p: unknown) => void) | undefined;
let kinds: Record<string, 'direct' | 'group'>;
let enqueue: ReturnType<typeof vi.fn>;
let retrySend: ReturnType<typeof vi.fn>;
let loadBeforeCalls: number;
let nextCm: number;

beforeEach(() => {
  const idb = new IDBFactory();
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
