import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLockCleanup } from '../../app/lockCleanup';
import { setEngineForTests } from '../../app/state';
import { EngineError, type Engine } from '../../engine';
import { PinStore, type Sealer } from './store';

const h = vi.hoisted(() => ({ store: null as unknown as PinStore }));
vi.mock('./instance', () => ({
  get pins() {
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

const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
interface Row {
  seq: number | null;
  clientMsgId: string;
  senderUserId: string;
  kind: string;
  state: string;
  body: unknown;
  status?: string;
  deleted?: boolean;
}
const msg = (n: number, sender = 'bob', kind = 'text'): Row => ({ seq: n, clientMsgId: uid(n), senderUserId: sender, kind, state: 'ok', body: { t: kind, text: `m${n}` } });
const prow = (seq: number, sender: string, target: number, on: boolean, at: number, from = 'bob', cm = `p${seq}`): Row => ({ seq, clientMsgId: cm, senderUserId: sender, kind: 'pin', state: 'ok', body: { v: 1, t: 'pin', id: uid(target), from, seq: target, on, at } });

let idb: IDBFactory;
let hist: Row[];
let outbox: Row[];
let enqueue: ReturnType<typeof vi.fn>;
let retrySend: ReturnType<typeof vi.fn>;
let discardFailed: ReturnType<typeof vi.fn>;
let listener: ((t: string, p: unknown) => void) | undefined;
let nextCm: number;
let loadBeforeCalls: number;

beforeEach(() => {
  idb = new IDBFactory();
  h.store = new PinStore(xor, () => idb);
  hist = [];
  outbox = [];
  nextCm = 1;
  loadBeforeCalls = 0;
  listener = undefined;
  enqueue = vi.fn(async (_c: string, body: unknown) => {
    const cm = `cm${nextCm++}`;
    outbox.push({ seq: null, clientMsgId: cm, senderUserId: 'me', kind: 'pin', state: 'ok', body, status: 'pending' });
    return cm;
  });
  retrySend = vi.fn(async () => undefined);
  discardFailed = vi.fn(async (cm: string) => void (outbox = outbox.filter((r) => r.clientMsgId !== cm)));
  const page = (rows: Row[], n: number) => ({ messages: [...rows.slice(-n), ...outbox], hasMore: rows.length > n });
  setEngineForTests({
    me: { userId: 'me' },
    getChat: (id: string) => (id === 'c' ? { kind: 'group', members: [{ userId: 'me', self: true, name: 'Me' }, { userId: 'bob', self: false, name: 'Bob' }] } : undefined),
    loadLatest: async (_c: string, n: number) => page(hist, n),
    loadBefore: async (_c: string, before: number, n: number) => {
      loadBeforeCalls++;
      return page(hist.filter((r) => r.seq! < before), n);
    },
    findMessage: async (_c: string, cm: string) => [...hist, ...outbox].find((r) => r.clientMsgId === cm) ?? null,
    enqueueBody: enqueue,
    retrySend,
    discardFailed,
    subscribe: (l: typeof listener) => ((listener = l), () => undefined),
  } as unknown as Engine);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const ids = async (): Promise<string[]> => (await sync.load('c')).items.map((i) => i.id);

describe('applyBatch', () => {
  it('pins resolve most recently pinned first (not by message date); unpin removes; ids include the pinned set', async () => {
    hist = [msg(1), msg(2), msg(3)];
    await sync.applyBatch('c', [prow(10, 'bob', 1, true, 1), prow(11, 'me', 3, true, 2), prow(12, 'bob', 2, true, 3)]);
    expect(await ids()).toEqual([uid(2), uid(3), uid(1)]); // message 2 was pinned last although message 3 is newer
    await sync.applyBatch('c', [prow(13, 'me', 2, false, 4)]);
    const l = await sync.load('c');
    expect(l.items.map((i) => i.id)).toEqual([uid(3), uid(1)]);
    expect(l.items[0]).toMatchObject({ by: 'me', seq: 3, pending: false });
    expect(l.ids.has(uid(2))).toBe(false);
  });
  it('re-pinning an old message puts it first again (the pin row of the latest pin decides)', async () => {
    hist = [msg(1), msg(2), msg(3)];
    await sync.applyBatch('c', [prow(10, 'bob', 3, true, 1), prow(11, 'bob', 2, true, 2), prow(12, 'bob', 1, true, 3)]);
    expect(await ids()).toEqual([uid(1), uid(2), uid(3)]);
    await sync.applyBatch('c', [prow(13, 'bob', 3, false, 4), prow(14, 'bob', 3, true, 5)]);
    expect(await ids()).toEqual([uid(3), uid(1), uid(2)]);
  });
  it('hides targets that are missing, deleted, not pinnable or whose author differs from `from`; keeps them in the slot', async () => {
    hist = [msg(1), { ...msg(2), deleted: true }, msg(3, 'cat'), msg(4, 'bob', 'call')];
    await sync.applyBatch('c', [prow(10, 'bob', 1, true, 1), prow(11, 'bob', 2, true, 2), prow(12, 'bob', 5, true, 3), prow(13, 'bob', 4, true, 4)]);
    expect(await ids()).toEqual([uid(1)]);
    expect((await sync.load('c')).ids.has(uid(5))).toBe(true); // target not on this device (yet)
    hist.push(msg(5));
    expect(await ids()).toEqual([uid(5), uid(1)]); // arrives later: resolves
  });
  it('a pin row naming the wrong author is ignored when the target is stored, and cannot block the genuine pin', async () => {
    hist = [msg(1, 'bob')];
    await sync.applyBatch('c', [prow(10, 'cat', 1, true, 1, 'cat')]); // forged `from`
    expect(await ids()).toEqual([]);
    expect((await sync.load('c')).ids.size).toBe(0);
    await sync.applyBatch('c', [prow(11, 'bob', 1, true, 2)]);
    expect(await ids()).toEqual([uid(1)]);
    await sync.applyBatch('c', [prow(12, 'cat', 1, false, 3, 'cat')]); // forged unpin
    expect(await ids()).toEqual([uid(1)]);
  });
  it('late retry of another target applies; stale retry of the same target does not; replays are harmless', async () => {
    hist = [msg(1), msg(2)];
    await sync.applyBatch('c', [prow(10, 'bob', 2, true, 500)]);
    await sync.applyBatch('c', [prow(11, 'bob', 1, true, 400)]);
    expect(await ids()).toEqual([uid(1), uid(2)]); // pin row 11 came after pin row 10
    await sync.applyBatch('c', [prow(12, 'bob', 1, false, 600)]);
    await sync.applyBatch('c', [prow(11, 'bob', 1, true, 400), prow(12, 'bob', 1, false, 600)]);
    expect(await ids()).toEqual([uid(2)]);
  });
  it('writes nothing for batches without pin rows, undecrypted rows or unknown chats', async () => {
    const spy = vi.spyOn(h.store, 'update');
    await sync.applyBatch('c', [msg(1), { ...prow(2, 'bob', 1, true, 1), state: 'pending-decrypt' }]);
    expect(spy).not.toHaveBeenCalled();
    expect((await sync.load('c')).items).toEqual([]);
  });
});

describe('pin()', () => {
  it('queues ONE sealed body with at > lastSentAt, shows it as pending, no unrelated work', async () => {
    hist = [msg(1)];
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    expect(await sync.pin('c', hist[0] as never, true)).toEqual({ ok: true });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]![1]).toEqual({ v: 1, t: 'pin', id: uid(1), from: 'bob', seq: 1, on: true, at: 1000 });
    expect((await sync.load('c')).items).toMatchObject([{ id: uid(1), pending: true, by: 'me' }]);
    expect(await sync.pin('c', hist[0] as never, true)).toEqual({ ok: true }); // same request while queued: no second send
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(await sync.pin('c', hist[0] as never, false)).toEqual({ ok: true });
    expect(enqueue.mock.calls[1]![1]).toMatchObject({ on: false, at: 1001 }); // strictly rising even with a stuck clock
    expect((await sync.load('c')).items).toEqual([]);
  });
  it('reconcile: the stored own row clears pending and becomes the entry', async () => {
    hist = [msg(1)];
    await sync.pin('c', hist[0] as never, true);
    const q = outbox[0]!;
    outbox = [];
    hist.push({ ...q, seq: 5, status: undefined });
    await sync.reconcile('c');
    const l = await sync.load('c');
    expect(l.items).toMatchObject([{ id: uid(1), pending: false, by: 'me' }]);
    expect(l.failed).toBe(false);
  });
  it('a discarded queued pin is dropped; a refused one is reported failed and retry() re-queues it', async () => {
    hist = [msg(1)];
    await sync.pin('c', hist[0] as never, true);
    outbox[0]!.status = 'failed';
    await sync.reconcile('c');
    expect((await sync.load('c')).failed).toBe(true);
    await sync.retry('c');
    expect(retrySend).toHaveBeenCalledWith('cm1');
    expect((await sync.load('c')).failed).toBe(false);
    outbox = []; // discarded
    await sync.reconcile('c');
    expect((await sync.load('c')).items).toEqual([]);
  });
  it('a refused pin of the opposite kind is discarded and replaced', async () => {
    hist = [msg(1)];
    await sync.pin('c', hist[0] as never, true);
    outbox[0]!.status = 'failed';
    await sync.reconcile('c');
    expect(await sync.pin('c', hist[0] as never, false)).toEqual({ ok: true }); // nothing effective to unpin -> no-op? discards the refused one
    expect(discardFailed).toHaveBeenCalledWith('cm1');
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect((await sync.load('c')).items).toEqual([]);
  });
  it('refuses: unsent / deleted / not pinnable targets, unknown chat, the 21st pin; nothing is sent', async () => {
    hist = Array.from({ length: 21 }, (_, i) => msg(i + 1));
    expect(await sync.pin('c', { ...msg(1), seq: null } as never, true)).toEqual({ ok: false, error: 'NOT_SENT' });
    expect(await sync.pin('c', { ...msg(1), deleted: true } as never, true)).toEqual({ ok: false, error: 'NOT_PINNABLE' });
    expect(await sync.pin('c', msg(1, 'bob', 'call') as never, true)).toEqual({ ok: false, error: 'NOT_PINNABLE' });
    expect(await sync.pin('zz', msg(1) as never, true)).toEqual({ ok: false, error: 'NO_CHAT' });
    for (let i = 1; i <= sync.MAX_PINS; i++) expect(await sync.pin('c', hist[i - 1] as never, true)).toEqual({ ok: true });
    expect(await sync.pin('c', hist[20] as never, true)).toEqual({ ok: false, error: 'LIMIT' });
    expect(enqueue).toHaveBeenCalledTimes(sync.MAX_PINS);
    expect(await sync.pin('c', hist[0] as never, false)).toEqual({ ok: true }); // unpinning is always allowed
    expect(await sync.pin('c', hist[20] as never, true)).toEqual({ ok: true });
  });
  it('an engine refusal changes nothing and returns its code', async () => {
    hist = [msg(1)];
    enqueue.mockRejectedValueOnce(new EngineError('PASSIVE_TAB', 'x'));
    expect(await sync.pin('c', hist[0] as never, true)).toEqual({ ok: false, error: 'PASSIVE_TAB' });
    expect((await sync.load('c')).items).toEqual([]);
  });
});

describe('catchUp', () => {
  it('folds pin rows from history back to upTo, then only scans the new part', async () => {
    hist = [msg(1), msg(2), prow(3, 'bob', 1, true, 5), msg(4)];
    await sync.catchUp('c');
    expect(await ids()).toEqual([uid(1)]);
    hist.push(prow(5, 'bob', 1, false, 6));
    await sync.catchUp('c');
    expect(await ids()).toEqual([]);
  });
  it('stops at the cap (2000 rows)', async () => {
    hist = Array.from({ length: 2600 }, (_, i) => msg(i + 1));
    await sync.catchUp('c');
    expect(loadBeforeCalls).toBeLessThanOrEqual(8);
  });
  it('a lock during a scan drops the result', async () => {
    hist = [msg(1), prow(2, 'bob', 1, true, 1)];
    const p = sync.catchUp('c');
    runLockCleanup();
    await p;
    expect((await sync.load('c')).items).toEqual([]); // the scan result was dropped, not applied
  });
});

describe('subscribe + service line helpers', () => {
  it('delivers now and on changes (stored batch, deleted target); stops after unsubscribe', async () => {
    hist = [msg(1)];
    const seen: string[][] = [];
    const off = sync.subscribe('c', (l) => seen.push(l.items.map((i) => i.id)));
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0));
    await sync.applyBatch('c', [prow(5, 'bob', 1, true, 1)]);
    await vi.waitFor(() => expect(seen.at(-1)).toEqual([uid(1)]));
    hist[0]!.deleted = true;
    listener?.('deleted', { chatId: 'c', mode: 'all', seqs: [1], clientMsgIds: [uid(1)], mediaIds: [] });
    await vi.waitFor(() => expect(seen.at(-1)).toEqual([]));
    off();
    const n = seen.length;
    await sync.applyBatch('c', [prow(6, 'bob', 1, false, 2)]);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.length).toBe(n);
  });
  it('target() resolves only a stored, live, same-author target; senderLabel names the pinner', async () => {
    hist = [msg(1), msg(2, 'cat')];
    const b = (t: number, from: string) => ({ v: 1, t: 'pin', id: uid(t), from, seq: t, on: true, at: 1 });
    expect(await sync.target('c', b(1, 'bob'))).toMatchObject({ seq: 1, view: { clientMsgId: expect.any(String), kind: 'text' } });
    expect(await sync.target('c', b(2, 'bob'))).toBeNull();
    expect(await sync.target('c', b(9, 'bob'))).toBeNull();
    expect(await sync.target('c', { t: 'pin' })).toBeNull();
    expect(sync.senderLabel('c', 'me')).toBeNull();
    expect(sync.senderLabel('c', 'bob')).toBe('Bob');
    expect(sync.senderLabel('c', 'zed')).toBe('');
  });
});
