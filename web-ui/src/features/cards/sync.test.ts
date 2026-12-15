import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import { EngineError, type Engine, type MessageView } from '../../engine';
import type { State } from './model';
import { CardStore, type Sealer } from './store';

const h = vi.hoisted(() => ({ store: null as unknown as CardStore }));
vi.mock('./instance', () => ({
  get cards() {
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
type Row = MessageView & { senderDevice?: string };
const TODO = uid(1);
const POLL = uid(2);
let seqNo: number;
const mkRow = (clientMsgId: string, sender: string, kind: string, body: unknown, over: Partial<Row> = {}): Row =>
  ({ key: `c:${seqNo}`, chatId: 'c', seq: seqNo++, clientMsgId, senderUserId: sender, outgoing: sender === 'me', ts: Date.now(), kind, body, state: 'ok', ...over }) as Row;
const todoMsg = (shared: boolean, author = 'bob', id = TODO): Row => mkRow(id, author, 'todo', { v: 1, t: 'todo', title: 'List', items: [{ id: 'a', text: 'milk' }, { id: 'b', text: 'eggs' }], shared });
const pollMsg = (multi = false, author = 'bob', id = POLL): Row => mkRow(id, author, 'poll', { v: 1, t: 'poll', q: 'Lunch?', opts: ['x', 'y', 'z'], multi });
const opRow = (sender: string, body: Record<string, unknown>, target = TODO, over: Partial<Row> = {}): Row =>
  mkRow(`ev${seqNo}`, sender, 'todo_op', { v: 1, t: 'todo_op', id: target, from: 'bob', at: Date.now() + seqNo, h: 1, ...body }, over);
const voteRow = (sender: string, body: Record<string, unknown>, target = POLL, over: Partial<Row> = {}): Row =>
  mkRow(`ev${seqNo}`, sender, 'vote', { v: 1, t: 'vote', id: target, from: 'bob', at: Date.now() + seqNo, h: 1, ...body }, over);

let idb: IDBFactory;
let hist: Row[];
let outbox: Row[];
let listener: ((t: string, p: unknown) => void) | undefined;
let nextCm: number;
let sendOp: ReturnType<typeof vi.fn>;
let sendVote: ReturnType<typeof vi.fn>;
let sendArt: ReturnType<typeof vi.fn>;
let retrySend: ReturnType<typeof vi.fn>;
let scan: ReturnType<typeof vi.fn>;

beforeEach(() => {
  idb = new IDBFactory();
  h.store = new CardStore(xor, () => idb);
  hist = [];
  outbox = [];
  nextCm = 1;
  seqNo = 1;
  listener = undefined;
  const queue = (kind: string) =>
    vi.fn(async (_c: string, body: Record<string, unknown>) => {
      const cm = `cm${nextCm++}`;
      outbox.push({ key: `pending:${cm}`, chatId: 'c', seq: null, clientMsgId: cm, senderUserId: 'me', outgoing: true, ts: 0, kind, body: { v: 1, t: kind, h: 1, ...body }, state: 'ok', status: 'pending' } as Row);
      return cm;
    });
  sendOp = queue('todo_op');
  sendArt = queue('article_op');
  sendVote = queue('vote');
  retrySend = vi.fn(async () => undefined);
  scan = vi.fn(async (_c: string, upTo: number) => ({ rows: hist.filter((r) => (r.kind === 'todo_op' || r.kind === 'vote' || r.kind === 'article_op') && r.seq! > upTo), newest: Math.max(0, ...hist.map((r) => r.seq!)), capped: false }));
  setEngineForTests({
    me: { userId: 'me' },
    getChat: (id: string) => (id === 'c' ? { kind: 'group', members: [] } : undefined),
    findMessage: async (_c: string, cm: string) => {
      const r = [...hist, ...outbox].find((x) => x.clientMsgId === cm);
      return r && (r.kind === 'todo_op' || r.kind === 'vote' || r.kind === 'article_op') ? null : (r ?? null);
    },
    findEvent: async (_c: string, cm: string) => {
      const r = [...outbox, ...hist].find((x) => x.clientMsgId === cm);
      return r && (r.kind === 'todo_op' || r.kind === 'vote' || r.kind === 'article_op') ? r : null;
    },
    scanEvents: scan,
    sendTodoOp: sendOp,
    sendVote,
    sendArticleOp: sendArt,
    retrySend,
    discardFailed: async (cm: string) => void (outbox = outbox.filter((r) => r.clientMsgId !== cm)),
    subscribe: (l: typeof listener) => ((listener = l), () => undefined),
  } as unknown as Engine);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const feed = async (...rows: Row[]): Promise<void> => {
  for (const r of rows) if (!hist.includes(r)) hist.push(r);
  await sync.applyBatch('c', rows);
};
/** the queued event becomes a stored row (what the server round trip does) */
const ack = async (): Promise<Row[]> => {
  const done = outbox.splice(0).map((o) => ({ ...o, seq: seqNo++, key: `c:${seqNo}`, status: 'sent' }) as Row);
  hist.push(...done);
  await sync.applyBatch('c', done);
  return done;
};
const todoOf = async (m: Row) => (await sync.load('c')).todo(m);
const pollOf = async (m: Row) => (await sync.load('c')).poll(m);
const ticked = async (m: Row): Promise<string[]> => (await todoOf(m))!.items.filter((i) => i.checked).map((i) => i.id);

describe('feed', () => {
  it('folds ticks, adds and a set from the author, and ignores a forged set / end by a third member', async () => {
    const t = todoMsg(false);
    const p = pollMsg();
    await feed(t, p);
    await feed(opRow('bob', { op: 'check', item: 'a', on: true }), opRow('carol', { op: 'check', item: 'b', on: true }), opRow('carol', { op: 'set', title: 'HACKED', items: [{ id: 'x', text: 'y' }] }));
    expect(await ticked(t)).toEqual(['a']); // carol is not the author of a list that is not shared
    expect((await todoOf(t))!.title).toBe('List');
    await feed(voteRow('carol', { ch: [1] }), voteRow('carol', { end: true }));
    expect(await pollOf(p)).toMatchObject({ closed: false, voters: 1, mine: [] });
    await feed(voteRow('bob', { end: true }));
    expect(await pollOf(p)).toMatchObject({ closed: true });
  });
  it('events that arrive before their card wait and fold when the card is stored (also via a view read)', async () => {
    const t = todoMsg(true);
    hist.push(t); // the card exists in the store but its row has not been fed yet
    hist.splice(hist.indexOf(t), 1);
    await feed(opRow('carol', { op: 'check', item: 'b', on: true }));
    expect((await h.store.load('c')).pending).toHaveLength(1);
    hist.push(t);
    expect(await ticked(t)).toEqual(['b']); // derived on read
    await sync.applyBatch('c', [t]);
    const s = await h.store.load('c');
    expect(s.pending).toHaveLength(0);
    expect(s.cards.size).toBe(1);
  });
  it('a read that finds waiting events persists them without a feed', async () => {
    const t = todoMsg(true);
    await feed(opRow('carol', { op: 'check', item: 'a', on: true }));
    hist.push(t);
    await ticked(t);
    await vi.waitFor(async () => expect((await h.store.load('c')).pending).toHaveLength(0));
    expect((await h.store.load('c')).cards.size).toBe(1);
  });
  it('a card deleted for everyone purges its state; rows for it are dropped; rows for a non-card id are ignored', async () => {
    const t = todoMsg(true);
    await feed(t, opRow('bob', { op: 'check', item: 'a', on: true }));
    expect((await h.store.load('c')).cards.size).toBe(1);
    listener!('deleted', { chatId: 'c', mode: 'all', seqs: [t.seq], clientMsgIds: [TODO], mediaIds: [] });
    await vi.waitFor(async () => expect((await h.store.load('c')).cards.size).toBe(0));
    hist[hist.indexOf(t)] = { ...t, kind: 'unknown', body: null, deleted: true };
    await feed(opRow('bob', { op: 'check', item: 'b', on: true }));
    expect((await h.store.load('c')).cards.size).toBe(0);
    expect((await h.store.load('c')).pending).toHaveLength(0);
    const text = mkRow(uid(9), 'bob', 'text', { v: 1, t: 'text', text: 'hi' });
    await feed(text, opRow('bob', { op: 'check', item: 'a', on: true }, uid(9)));
    expect((await h.store.load('c')).pending).toHaveLength(0);
  });
  it('rows of a target that is not a checklist / poll of the matching kind change nothing', async () => {
    const p = pollMsg();
    await feed(p, opRow('bob', { op: 'check', item: 'a', on: true }, POLL));
    expect((await h.store.load('c')).cards.size).toBe(0);
    expect((await pollOf(p))!.voters).toBe(0);
  });
  it('catch-up reads rows above upTo once, records upTo, and prunes cards deleted meanwhile', async () => {
    const t = todoMsg(true);
    hist.push(t, opRow('bob', { op: 'check', item: 'a', on: true }), opRow('carol', { op: 'check', item: 'b', on: true }));
    await sync.catchUp('c');
    expect(scan).toHaveBeenLastCalledWith('c', 0, sync.CATCHUP_CAP);
    expect(await ticked(t)).toEqual(['a', 'b']);
    const upTo = (await h.store.load('c')).upTo;
    expect(upTo).toBeGreaterThan(0);
    await sync.catchUp('c');
    expect(scan).toHaveBeenLastCalledWith('c', upTo, sync.CATCHUP_CAP);
    hist[hist.indexOf(t)] = { ...t, kind: 'unknown', body: null, deleted: true };
    await sync.catchUp('c');
    expect((await h.store.load('c')).cards.size).toBe(0);
  });
});

describe('checklist actions', () => {
  it('check queues one hidden event with from = the author and a rising `at`, shows at once, and settles when stored; a repeat is a no-op', async () => {
    const t = todoMsg(true);
    await feed(t);
    expect(await sync.check('c', t, 'a', true)).toEqual({ ok: true });
    expect(sendOp).toHaveBeenCalledTimes(1);
    const first = sendOp.mock.calls[0]![1] as { id: string; from: string; at: number; op: string; item: string; on: boolean };
    expect(first).toMatchObject({ id: TODO, from: 'bob', op: 'check', item: 'a', on: true });
    expect(await todoOf(t)).toMatchObject({ pending: true, failed: false, done: 1, canTick: true, canEdit: false });
    expect(await sync.check('c', t, 'a', true)).toEqual({ ok: true }); // already ticked (queued): nothing sent
    expect(sendOp).toHaveBeenCalledTimes(1);
    expect(await sync.check('c', t, 'b', true)).toEqual({ ok: true });
    expect((sendOp.mock.calls[1]![1] as { at: number }).at).toBeGreaterThan(first.at);
    await ack();
    const s = await h.store.load('c');
    expect(s.own).toHaveLength(0);
    expect(s.sentAt).toBeGreaterThanOrEqual(first.at);
    expect(await todoOf(t)).toMatchObject({ pending: false, done: 2 });
    expect((await todoOf(t))!.items[0]).toMatchObject({ checked: true, by: 'me' });
  });
  it('rights mirror the receivers: not shared = author only; set = author only; NOT_SENT, NOT_CARD, BAD_ARGUMENT', async () => {
    const t = todoMsg(false);
    await feed(t);
    expect(await sync.check('c', t, 'a', true)).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(await sync.addItems('c', t, ['x'])).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(await sync.setTodo('c', t, { title: 'x', items: [{ text: 'y' }] })).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    const shared = todoMsg(true, 'bob', uid(5));
    await feed(shared);
    expect(await sync.setTodo('c', shared, { title: 'x', items: [{ text: 'y' }] })).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    expect(await sync.check('c', shared, 'zz', true)).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
    expect(await sync.check('c', { ...shared, seq: null }, 'a', true)).toEqual({ ok: false, error: 'NOT_SENT' });
    expect(await sync.check('c', { ...shared, kind: 'text' }, 'a', true)).toEqual({ ok: false, error: 'NOT_CARD' });
    expect(await sync.check('nope', shared, 'a', true)).toEqual({ ok: false, error: 'NO_CHAT' });
    expect(sendOp).not.toHaveBeenCalled();
  });
  it('the author may edit: addItems makes fresh ids, setTodo keeps ids of existing rows, a no-change set sends nothing', async () => {
    const t = todoMsg(false, 'me');
    await feed(t);
    expect(await sync.addItems('c', t, ['  bread ', '', 'butter'])).toEqual({ ok: true });
    const add = sendOp.mock.calls[0]![1] as { op: string; items: { id: string; text: string }[] };
    expect(add.items.map((i) => i.text)).toEqual(['bread', 'butter']);
    expect(add.items.every((i) => /^[a-z0-9]{1,8}$/.test(i.id))).toBe(true);
    expect(new Set([...add.items.map((i) => i.id), 'a', 'b']).size).toBe(4);
    expect((await todoOf(t))!.items.map((i) => i.text)).toEqual(['milk', 'eggs', 'bread', 'butter']);
    await ack();
    expect(await sync.setTodo('c', t, { title: 'List', items: (await todoOf(t))!.items })).toEqual({ ok: true }); // unchanged
    expect(sendOp).toHaveBeenCalledTimes(1);
    expect(await sync.setTodo('c', t, { title: ' New ', items: [{ id: 'b', text: 'eggs!' }, { text: 'fresh' }, { id: 'zz', text: 'unknown id gets a new one' }] })).toEqual({ ok: true });
    const set = sendOp.mock.calls[1]![1] as { op: string; title: string; items: { id: string; text: string }[] };
    expect(set.title).toBe('New');
    expect(set.items[0]).toEqual({ id: 'b', text: 'eggs!' });
    expect(set.items[1]!.id).not.toBe('b');
    expect(set.items[2]!.id).not.toBe('zz');
    expect(await sync.setTodo('c', t, { title: 'x', items: [] })).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
    expect(await sync.setTodo('c', t, { title: 'x'.repeat(201), items: [{ text: 'a' }] })).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
  });
  it('addItems answers LIMIT past 100 items and BAD_ARGUMENT for too many / too long rows', async () => {
    const t = todoMsg(true);
    t.body = { v: 1, t: 'todo', title: '', shared: true, items: Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, text: 'x' })) };
    await feed(t);
    for (let k = 0; k < 5; k++) expect(await sync.addItems('c', t, Array.from({ length: 10 }, (_, i) => `n${k}${i}`))).toEqual({ ok: true });
    expect(await sync.addItems('c', t, ['one more'])).toEqual({ ok: false, error: 'LIMIT' });
    expect(await sync.addItems('c', t, Array.from({ length: 11 }, () => 'x'))).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
    expect(await sync.addItems('c', t, ['x'.repeat(201)])).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
  });
  it('BUSY after 40 unconfirmed events; an engine error is reported and nothing is recorded', async () => {
    const t = todoMsg(true);
    await feed(t);
    for (let i = 0; i < 40; i++) expect(await sync.addItems('c', t, [`r${i}`])).toEqual({ ok: true });
    expect((await h.store.load('c')).own).toHaveLength(40);
    expect(await sync.addItems('c', t, ['one more'])).toEqual({ ok: false, error: 'BUSY' });
    sendOp.mockRejectedValueOnce(new EngineError('PASSIVE_TAB'));
    await ack();
    expect(await sync.check('c', t, 'a', true)).toEqual({ ok: false, error: 'PASSIVE_TAB' });
    expect((await h.store.load('c')).own).toHaveLength(0);
  });
  it('a refused event shows as failed and retry re-queues it; a discarded one disappears', async () => {
    const t = todoMsg(true);
    await feed(t);
    await sync.check('c', t, 'a', true);
    outbox[0]!.status = 'failed';
    await sync.reconcile('c');
    expect(await todoOf(t)).toMatchObject({ pending: true, failed: true });
    await sync.retry('c');
    expect(retrySend).toHaveBeenCalledWith('cm1');
    expect(await todoOf(t)).toMatchObject({ failed: false });
    outbox.length = 0;
    await sync.reconcile('c');
    expect(await todoOf(t)).toMatchObject({ pending: false, done: 0 });
  });
  it('todoCopy is the current list, unchecked, with its own share setting; null for a poll', async () => {
    const t = todoMsg(true);
    await feed(t, opRow('bob', { op: 'check', item: 'a', on: true }), opRow('bob', { op: 'add', items: [{ id: 'n', text: 'new' }] }));
    const cards = await sync.load('c');
    expect(cards.todoCopy(t)).toEqual({ title: 'List', items: [{ id: 'a', text: 'milk' }, { id: 'b', text: 'eggs' }, { id: 'n', text: 'new' }], shared: true });
    const p = pollMsg();
    await feed(p);
    expect(cards.todoCopy(p)).toBeNull();
  });
});

describe('eviction during a scan', () => {
  it('a catch-up whose batch evicts cards leaves upTo at 0 so the next scan rebuilds them (foldBatch seam and the real scan)', async () => {
    const n = 505;
    const cardRows: Row[] = [];
    const evs: Row[] = [];
    for (let i = 0; i < n; i++) {
      const id = uid(1000 + i);
      cardRows.push(todoMsg(true, 'bob', id));
      evs.push(opRow('bob', { op: 'check', item: 'a', on: true }, id));
    }
    hist.push(...cardRows, ...evs);
    await sync.catchUp('c');
    const st = await h.store.load('c');
    expect(st.cards.size).toBe(500);
    expect(st.upTo).toBe(0);
    expect(st.evicted).toBeUndefined();
    // the same through the exported seam: a batch that evicts keeps the cursor at 0 even though it covers seq 9999
    const { applyRow } = await import('./model');
    const target = (id: string) => ({ id, kind: 'todo' as const, author: 'bob', body: { title: 'T', items: [{ id: 'a', text: 'x' }], shared: true } });
    let s: State = { cards: new Map(), pending: [], upTo: 0, sentAt: 0, own: [] };
    for (let i = 0; i < 500; i++) s = applyRow(s, { seq: i + 1, sender: 'bob', device: 'd', ts: 1, body: { v: 1, t: 'todo_op', id: uid(i), from: 'bob', at: i + 1, h: 1, op: 'check', item: 'a', on: true } }, target(uid(i)), 1);
    const res = new Map([[uid(900), target(uid(900))]]);
    const ev = { seq: 600, sender: 'bob', device: 'd', ts: 1, body: { v: 1 as const, t: 'todo_op' as const, id: uid(900), from: 'bob', at: 600, h: 1 as const, op: 'check' as const, item: 'a', on: true } };
    const out = sync.foldBatch(s, [ev], res, [], new Set(), [], 9999, 1);
    expect(out.upTo).toBe(0);
    expect(out.evicted).toBeUndefined();
    expect(sync.foldBatch({ ...s, upTo: 5 }, [], new Map(), [], new Set(), [], 9999, 1).upTo).toBe(9999); // no eviction: the scan advances
  });
});

describe('poll actions', () => {
  it('vote validates, shows at once, never sends a no-op; take back with []; results show after voting, after close, always to the author', async () => {
    const p = pollMsg(false);
    await feed(p);
    expect(await pollOf(p)).toMatchObject({ showResults: false, canVote: true, canEnd: false, mine: [] });
    expect(await sync.vote('c', p, [0, 1])).toEqual({ ok: false, error: 'BAD_CHOICE' });
    expect(await sync.vote('c', p, [3])).toEqual({ ok: false, error: 'BAD_CHOICE' });
    expect(await sync.vote('c', p, [1])).toEqual({ ok: true });
    expect(sendVote).toHaveBeenCalledTimes(1);
    expect(sendVote.mock.calls[0]![1]).toMatchObject({ id: POLL, from: 'bob', ch: [1] });
    expect(await pollOf(p)).toMatchObject({ showResults: true, mine: [1], voters: 1, pending: true });
    expect((await pollOf(p))!.opts.map((o) => [o.count, o.pct, o.mine])).toEqual([[0, 0, false], [1, 100, true], [0, 0, false]]);
    expect(await sync.vote('c', p, [1])).toEqual({ ok: true });
    expect(sendVote).toHaveBeenCalledTimes(1);
    await ack();
    expect(await sync.vote('c', p, [])).toEqual({ ok: true });
    expect(sendVote.mock.calls[1]![1]).toMatchObject({ ch: [] });
    expect(await pollOf(p)).toMatchObject({ mine: [], voters: 0 });
  });
  it('a multi-choice poll takes several; the author sees results without voting and closes; nobody votes after the close; others cannot close', async () => {
    const mine = pollMsg(true, 'me');
    await feed(mine);
    expect(await pollOf(mine)).toMatchObject({ showResults: true, canEnd: true });
    expect(await sync.vote('c', mine, [0, 2])).toEqual({ ok: true });
    await ack();
    expect(await sync.endPoll('c', mine)).toEqual({ ok: true });
    expect(sendVote.mock.calls[1]![1]).toMatchObject({ id: POLL, from: 'me', end: true });
    await ack();
    expect(await pollOf(mine)).toMatchObject({ closed: true, canVote: false, canEnd: false });
    expect(await sync.vote('c', mine, [1])).toEqual({ ok: false, error: 'CLOSED' });
    expect(await sync.endPoll('c', mine)).toEqual({ ok: true }); // closed already
    expect(sendVote).toHaveBeenCalledTimes(2);
    const other = pollMsg(false, 'bob', uid(7));
    await feed(other);
    expect(await sync.endPoll('c', other)).toEqual({ ok: false, error: 'NOT_ALLOWED' });
  });
});

describe('article edit actions', () => {
  const ART = uid(7);
  const artMsg = (author = 'me'): Row => mkRow(ART, author, 'article', { v: 1, t: 'article', title: 'Title', md: 'first text' });
  const artOf = async (m: Row) => (await sync.load('c')).article(m);
  it('the author edits: one hidden event, shown at once, settles when stored; a no-change save sends nothing', async () => {
    const m = artMsg();
    await feed(m);
    expect(await artOf(m)).toMatchObject({ title: 'Title', md: 'first text', edited: false, canEdit: true });
    expect(await sync.setArticle('c', m, { title: 'Title', md: 'first text' })).toEqual({ ok: true });
    expect(sendArt).not.toHaveBeenCalled();
    expect(await sync.setArticle('c', m, { title: ' New title ', md: 'second text' })).toEqual({ ok: true });
    expect(sendArt.mock.calls[0]![1]).toMatchObject({ id: ART, from: 'me', op: 'set', title: 'New title', md: 'second text' });
    expect(await artOf(m)).toMatchObject({ title: 'New title', md: 'second text', edited: true, pending: true });
    await ack();
    expect(await artOf(m)).toMatchObject({ md: 'second text', edited: true, pending: false });
  });
  it('a peer sees the author edit; a non-author cannot edit; bad input is refused', async () => {
    const m = artMsg('bob');
    await feed(m);
    expect(await artOf(m)).toMatchObject({ canEdit: false });
    expect(await sync.setArticle('c', m, { title: 'x', md: 'y' })).toEqual({ ok: false, error: 'NOT_ALLOWED' });
    await feed(mkRow('ev1', 'bob', 'article_op', { v: 1, t: 'article_op', id: ART, from: 'bob', at: Date.now(), h: 1, op: 'set', title: 'Edited', md: 'by bob' }));
    expect(await artOf(m)).toMatchObject({ title: 'Edited', md: 'by bob', edited: true });
    await feed(mkRow('ev2', 'carol', 'article_op', { v: 1, t: 'article_op', id: ART, from: 'bob', at: Date.now() + 10, h: 1, op: 'set', title: 'Hijack', md: 'no' }));
    expect(await artOf(m)).toMatchObject({ title: 'Edited' });
    const mine = artMsg('me');
    expect(await sync.setArticle('c', { ...mine, clientMsgId: ART }, { title: '', md: 'y' })).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
    expect(await sync.setArticle('c', { ...mine, clientMsgId: ART }, { title: 'x', md: 'a'.repeat(50_001) })).toEqual({ ok: false, error: 'BAD_ARGUMENT' });
  });
});
