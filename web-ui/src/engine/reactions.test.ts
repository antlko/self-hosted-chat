// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { type MessageRecord, put } from '../store/types';
import { REACTIONS, decodeBody, encodeBody } from './body';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { newUuid } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

const HEART = '❤️';
const FIRE = '\u{1F525}';
const THUMB = '\u{1F44D}';

async function setup(now?: () => number) {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30, ...(now ? { now } : {}) });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  const b = await addPeer(e, chatId);
  await a.installChain();
  await b.installChain();
  const ctx = e.internals.ctx;
  const feed = (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(chatId, items);
  const rec = async (seq: number) => (await ctx.store.getMessage(chatId, seq))!;
  const list = async () => (await e.loadLatest(chatId, 500)).messages;
  const view = async (id: string) => (await list()).find((m) => m.clientMsgId === id);
  const events: { chatId: string; clientMsgIds: string[] }[] = [];
  e.events.on('reactions', (p) => events.push(p));
  return { e, be, chatId, a, b, ctx, feed, rec, list, view, events, store };
}
type S = Awaited<ReturnType<typeof setup>>;
type Peer = S['a'];
const react = (p: Peer, target: { clientMsgId: string }, from: string, e: string, at: number, seq: number) => p.seal({ v: 1, t: 'reaction', id: target.clientMsgId, from, e, at }, seq);

describe('decodeBody: reaction', () => {
  const dec = (o: unknown) => decodeBody(encodeBody(o as never));
  const id = newUuid();
  const ok = { v: 1, t: 'reaction', id, from: 'user-1', e: HEART, at: 5 };
  const unknown = { v: 1, t: 'unknown' };
  it('accepts a well-formed reaction, normalises the bare heart, treats removal and off-list emoji as ""', () => {
    expect(dec(ok)).toEqual(ok);
    expect(dec({ ...ok, e: '❤' })).toEqual(ok);
    expect(dec({ ...ok, e: '' })).toEqual({ ...ok, e: '' });
    for (const e of ['x', 'hello', '‮' + THUMB, THUMB + '‮', '\u{1F4A9}', '‍', '<b>']) expect(dec({ ...ok, e })).toEqual({ ...ok, e: '' });
    for (const e of REACTIONS) expect(dec({ ...ok, e })).toEqual({ ...ok, e });
    expect(dec({ ...ok, e: '\u{1F44E}' })).toMatchObject({ e: '\u{1F44E}' }); // reserved, accepted
  });
  it('structural problems are unknown and never throw; extra keys are never copied', () => {
    const bad: unknown[] = [
      { ...ok, e: 'a'.repeat(17) },
      { ...ok, e: 5 },
      { ...ok, e: undefined },
      { ...ok, id: 'nope' },
      { ...ok, id: id.toUpperCase() },
      { ...ok, from: '' },
      { ...ok, from: 'x'.repeat(65) },
      { ...ok, from: 'bad user' },
      { ...ok, from: 7 },
      { ...ok, at: -1 },
      { ...ok, at: 1.5 },
      { ...ok, at: '5' },
      { ...ok, at: 2 ** 53 },
      { ...ok, at: undefined },
    ];
    for (const b of bad) expect(dec(b)).toEqual(unknown);
    const withProto = decodeBody(new TextEncoder().encode(`{"v":1,"t":"reaction","id":"${id}","from":"u","e":"","at":1,"__proto__":{"x":1},"extra":"y"}`))!;
    expect(withProto).toEqual({ v: 1, t: 'reaction', id, from: 'u', e: '', at: 1 });
    expect(Object.keys(withProto)).toEqual(['v', 't', 'id', 'from', 'e', 'at']);
  });
});

describe('receiving reactions', () => {
  it('applies a reaction to its target; the reaction row is hidden; views group by emoji (count desc, then earliest)', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    await s.feed(m1);
    await s.feed(await react(s.b, m1, s.a.userId, THUMB, 10, 2));
    await s.feed(await react(s.a, m1, s.a.userId, HEART, 20, 3)); // own message
    expect(await s.view(m1.clientMsgId)).toMatchObject({ reactions: [{ emoji: THUMB, userIds: [s.b.userId], mine: false }, { emoji: HEART, userIds: [s.a.userId], mine: false }] });
    const c = await addPeer(s.e, s.chatId);
    await c.installChain();
    await s.feed(await react(c, m1, s.a.userId, HEART, 30, 4));
    const v = await s.view(m1.clientMsgId);
    expect(v!.reactions).toEqual([{ emoji: HEART, userIds: [s.a.userId, c.userId], mine: false }, { emoji: THUMB, userIds: [s.b.userId], mine: false }]);
    expect(v!.myReaction).toBeUndefined();
    expect((await s.list()).map((m) => m.seq)).toEqual([1]);
    expect(await s.e.findMessage(s.chatId, (await s.rec(2)).clientMsgId)).toBeNull();
    expect(s.events.flatMap((x) => x.clientMsgIds)).toContain(m1.clientMsgId);
    await s.e.stop();
  });

  it('only a target in the same chat whose real author equals `from` is affected', async () => {
    const s = await setup();
    const m1 = await s.a.seal('A text', 1);
    await s.feed(m1);
    // wrong `from` (claims B wrote it)
    await s.feed(await react(s.b, m1, s.b.userId, HEART, 5, 2));
    expect((await s.rec(1)).reactions).toBeUndefined();
    // another chat: same clientMsgId named by a member of that chat
    const chat2 = await s.e.createChat('group', 'H');
    const c = await addPeer(s.e, chat2);
    await c.installChain();
    await s.ctx.msgs.ingest(chat2, [await react(c, m1, s.a.userId, HEART, 5, 1)]);
    expect((await s.rec(1)).reactions).toBeUndefined();
    // hostile reuse of a clientMsgId: B's message with A's id never carries a reaction meant for A's message
    const right = await react(s.b, m1, s.a.userId, THUMB, 6, 3);
    await s.feed(right);
    expect((await s.rec(1)).reactions).toEqual([{ u: s.b.userId, e: THUMB, at: 6, s: 3 }]);
    await s.e.stop();
  });

  it('has no side effects: unread, preview, activity and the archive state are untouched', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    await s.feed(m1);
    await s.e.archiveChat(s.chatId);
    const before = { ...s.e.getChat(s.chatId)! };
    await s.feed(await react(s.b, m1, s.a.userId, HEART, 5, 2), await react(s.b, { clientMsgId: newUuid() }, s.a.userId, HEART, 6, 3));
    const after = s.e.getChat(s.chatId)!;
    expect(after.unread).toBe(before.unread);
    expect(after.lastMessage).toEqual(before.lastMessage);
    expect(after.lastActivityTs).toBe(before.lastActivityTs);
    expect(after.archived).toBe(true);
    expect((await s.ctx.store.queryMessages(s.chatId, { limit: 9, order: 'asc' })).map((m) => m.seq)).toEqual([1, 2, 3]); // rows kept for seq dedupe
    await s.e.stop();
  });

  it('last writer wins by (at, seq), not by arrival or seq alone; a removal is not resurrected by an older late reaction', async () => {
    const s = await setup();
    const m1 = await s.a.seal('t', 1);
    await s.feed(m1);
    // 🔥 has the later `at` but the LOWER seq than the older-at thumb
    await s.feed(await react(s.b, m1, s.a.userId, THUMB, 100, 10));
    await s.feed(await react(s.b, m1, s.a.userId, FIRE, 200, 5));
    expect((await s.rec(1)).reactions).toEqual([{ u: s.b.userId, e: FIRE, at: 200, s: 5 }]);
    // equal `at`: higher seq wins
    await s.feed(await react(s.b, m1, s.a.userId, HEART, 200, 11));
    expect((await s.rec(1)).reactions![0]).toMatchObject({ e: HEART, s: 11 });
    // removal, then an older reaction arriving late
    await s.feed(await react(s.b, m1, s.a.userId, '', 300, 12));
    await s.feed(await react(s.b, m1, s.a.userId, THUMB, 250, 13));
    expect((await s.rec(1)).reactions).toEqual([{ u: s.b.userId, e: '', at: 300, s: 12 }]);
    expect((await s.view(m1.clientMsgId))!.reactions).toBeUndefined();
    // a removal that arrives first also blocks the older reaction
    const m2 = await s.a.seal('t2', 14);
    await s.feed(m2);
    await s.feed(await react(s.a, m2, s.a.userId, '', 50, 16));
    await s.feed(await react(s.a, m2, s.a.userId, FIRE, 40, 15));
    expect((await s.view(m2.clientMsgId))!.reactions).toBeUndefined();
    await s.e.stop();
  });

  it('several reactions to one stored target in one batch build on each other', async () => {
    const s = await setup();
    const m1 = await s.a.seal('t', 1);
    await s.feed(m1);
    await s.feed(await react(s.b, m1, s.a.userId, THUMB, 1, 2), await react(s.a, m1, s.a.userId, FIRE, 2, 3), await react(s.b, m1, s.a.userId, HEART, 3, 4));
    expect((await s.rec(1)).reactions!.map((x) => [x.u === s.a.userId ? 'a' : 'b', x.e])).toEqual([['b', HEART], ['a', FIRE]]);
    await s.e.stop();
  });
});

describe('reaction intents', () => {
  it('a reaction before its target (same batch, later batch) is applied when the target is ok', async () => {
    const s = await setup();
    const t1 = await s.a.seal('same batch', 2);
    const t2 = await s.a.seal('later batch', 4);
    await s.feed(await react(s.b, t1, s.a.userId, HEART, 1, 1), t1); // same batch: reaction has the LOWER seq
    expect((await s.rec(2)).reactions).toEqual([{ u: s.b.userId, e: HEART, at: 1, s: 1 }]);
    await s.feed(await react(s.b, t2, s.a.userId, FIRE, 2, 3));
    const intents = (await s.ctx.store.getMeta<{ id: string; e: string }[]>(`rxintents:${s.chatId}`))!;
    expect(intents).toMatchObject([{ id: t2.clientMsgId, e: FIRE }]);
    await s.feed(t2);
    expect((await s.rec(4)).reactions).toEqual([{ u: s.b.userId, e: FIRE, at: 2, s: 3 }]);
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeUndefined();
    expect(s.events.flatMap((x) => x.clientMsgIds)).toContain(t2.clientMsgId);
    await s.e.stop();
  });

  it('keeps one intent per (id, user): the highest (at, seq)', async () => {
    const s = await setup();
    const t = await s.a.seal('later', 9);
    await s.feed(await react(s.b, t, s.a.userId, HEART, 5, 1), await react(s.b, t, s.a.userId, THUMB, 9, 2), await react(s.b, t, s.a.userId, FIRE, 7, 3), await react(s.a, t, s.a.userId, FIRE, 1, 4));
    const intents = (await s.ctx.store.getMeta<{ userId: string; e: string }[]>(`rxintents:${s.chatId}`))!;
    expect(intents.map((x) => [x.userId === s.b.userId ? 'b' : 'a', x.e]).sort()).toEqual([['a', FIRE], ['b', THUMB]]);
    await s.feed(t);
    expect((await s.rec(9)).reactions!.find((x) => x.u === s.b.userId)).toMatchObject({ e: THUMB, at: 9 });
    await s.e.stop();
  });

  it('wrong `from` is ignored and the intent is spent; a target pending-decrypt waits for the decrypt', async () => {
    const s = await setup();
    const forged = await s.a.seal('A', 3);
    await s.feed(await react(s.b, forged, s.b.userId, HEART, 1, 1), forged); // claims B authored A's message
    expect((await s.rec(3)).reactions).toBeUndefined();
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeUndefined();
    // the same lie when the reaction came EARLIER than the target (intent path)
    const forged2 = await s.a.seal('A again', 8);
    await s.feed(await react(s.b, forged2, s.b.userId, HEART, 1, 7));
    expect(await s.ctx.store.getMeta<unknown[]>(`rxintents:${s.chatId}`)).toHaveLength(1);
    await s.feed(forged2);
    expect((await s.rec(8)).reactions).toBeUndefined();
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeUndefined();

    const c = await addPeer(s.e, s.chatId); // sender key not installed yet
    const target = await c.seal('secret', 15);
    await s.feed(target);
    expect((await s.rec(15)).state).toBe('pending-decrypt');
    await s.feed(await react(s.b, target, c.userId, FIRE, 1, 16));
    expect((await s.rec(15)).reactions).toBeUndefined();
    expect(await s.ctx.store.getMeta<unknown[]>(`rxintents:${s.chatId}`)).toHaveLength(1);
    await c.installChain();
    await s.ctx.msgs.retryPending(s.chatId);
    expect(await s.rec(15)).toMatchObject({ state: 'ok', reactions: [{ u: s.b.userId, e: FIRE }] });
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeUndefined();
    await s.e.stop();
  });

  it('a reaction message that itself was pending-decrypt applies to a stored target once it decrypts', async () => {
    const s = await setup();
    const m1 = await s.a.seal('t', 1);
    await s.feed(m1);
    const c = await addPeer(s.e, s.chatId);
    await s.feed(await react(c, m1, s.a.userId, HEART, 1, 2)); // c's key unknown: stored undecrypted
    expect((await s.rec(1)).reactions).toBeUndefined();
    await c.installChain();
    await s.ctx.msgs.retryPending(s.chatId);
    expect((await s.rec(1)).reactions).toEqual([{ u: c.userId, e: HEART, at: 1, s: 2 }]);
    await s.e.stop();
  });

  it('intents are bounded: 100 per sending device, 2000 per chat, 120 days; other members are not evicted', async () => {
    const s = await setup();
    let seq = 0;
    const mine = await s.a.seal('mine', 5000);
    await s.feed(await react(s.a, mine, s.a.userId, HEART, 1, ++seq));
    for (let i = 0; i < 101; i++) await s.feed(await react(s.b, { clientMsgId: newUuid() }, s.a.userId, HEART, 1, ++seq));
    const list = (await s.ctx.store.getMeta<{ id: string; device: string }[]>(`rxintents:${s.chatId}`))!;
    expect(list.filter((x) => x.device === s.b.deviceId)).toHaveLength(100);
    expect(list.some((x) => x.id === mine.clientMsgId)).toBe(true);

    // per chat 2000: seed 1999 foreign intents, add 3 more -> newest 2000 kept
    const now = Date.now();
    const seed = Array.from({ length: 1999 }, (_, i) => ({ id: newUuid(), from: 'x', userId: 'u' + i, device: 'dev' + (i % 50), e: HEART, at: 1, seq: 1, ts: now - 1000 + i }));
    await s.ctx.apply([put('meta', { key: `rxintents:${s.chatId}`, value: seed })]);
    for (let i = 0; i < 3; i++) await s.feed(await react(s.a, { clientMsgId: newUuid() }, s.a.userId, HEART, 1, ++seq));
    const big = (await s.ctx.store.getMeta<{ id: string }[]>(`rxintents:${s.chatId}`))!;
    expect(big).toHaveLength(2000);
    expect(big.some((x) => x.id === seed[0]!.id)).toBe(false);
    expect(big.some((x) => x.id === seed[1999 - 1]!.id)).toBe(true);

    // age 120 days
    const old = { id: newUuid(), from: 'x', userId: 'old', device: 'old-dev', e: HEART, at: 1, seq: 1, ts: now - 121 * 24 * 3600 * 1000 };
    await s.ctx.apply([put('meta', { key: `rxintents:${s.chatId}`, value: [old] })]);
    await s.feed(await react(s.a, { clientMsgId: newUuid() }, s.a.userId, HEART, 1, seq + 1));
    const aged = (await s.ctx.store.getMeta<{ id: string }[]>(`rxintents:${s.chatId}`))!;
    expect(aged.some((x) => x.id === old.id)).toBe(false);
    expect(aged).toHaveLength(1);
    await s.e.stop();
  });
});

describe('reactions and deletion', () => {
  it('delete for everyone / for me erases the reactions; later reactions are ignored; a delete and a reaction in one batch do not resurrect the row', async () => {
    const s = await setup();
    const m1 = await s.a.seal('one', 1);
    const m2 = await s.a.seal('two', 2);
    await s.feed(m1, m2);
    await s.feed(await react(s.b, m1, s.a.userId, HEART, 1, 3), await react(s.b, m2, s.a.userId, HEART, 1, 4));
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 5));
    expect(await s.rec(1)).toMatchObject({ deleted: 'all', body: null });
    expect((await s.rec(1)).reactions).toBeUndefined();
    await s.feed(await react(s.b, m1, s.a.userId, FIRE, 5, 6));
    expect((await s.rec(1)).reactions).toBeUndefined();
    await s.e.deleteMessagesForMe(s.chatId, [m2.clientMsgId]);
    expect((await s.rec(2)).reactions).toBeUndefined();
    await s.feed(await react(s.b, m2, s.a.userId, FIRE, 9, 7));
    expect((await s.rec(2)).reactions).toBeUndefined();
    // delete + reaction for a stored target in ONE batch (the reaction is applied after the tombstone)
    const m3 = await s.a.seal('three', 8);
    await s.feed(m3);
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m3.clientMsgId] }, 9), await react(s.b, m3, s.a.userId, HEART, 1, 10));
    expect(await s.rec(8)).toMatchObject({ deleted: 'all', body: null });
    expect((await s.rec(8)).reactions).toBeUndefined();
    await s.e.stop();
  });

  it('non-reactable targets (call, meta) ignore reactions', async () => {
    const s = await setup();
    const call = await s.a.seal({ v: 1, t: 'call', callId: 'x', callKey: 'k', video: false }, 1);
    await s.feed(call);
    await s.feed(await react(s.b, call, s.a.userId, HEART, 1, 2));
    expect((await s.rec(1)).reactions).toBeUndefined();
    await s.e.stop();
  });
});

describe('bounds: 256 slots per message', () => {
  const slots = (n: number, cleared = -1) => Array.from({ length: n }, (_, i) => ({ u: 'u' + i, e: i === cleared ? '' : HEART, at: 1 + i, s: 1 + i }));
  const seeded = async (s: S, reactions: MessageRecord['reactions']) => {
    const m = await s.a.seal('t', 1);
    await s.feed(m);
    await s.ctx.apply([put('messages', { ...(await s.rec(1)), reactions })]);
    return m;
  };
  it('a full message ignores new users, evicts a cleared slot first, and still updates existing users', async () => {
    const s = await setup();
    const m = await seeded(s, slots(256));
    await s.feed(await react(s.b, m, s.a.userId, FIRE, 5000, 2));
    expect((await s.rec(1)).reactions).toHaveLength(256);
    expect((await s.rec(1)).reactions!.some((x) => x.u === s.b.userId)).toBe(false);
    const known = { ...(await s.rec(1)), reactions: slots(256).map((x, i) => (i === 0 ? { ...x, u: s.b.userId } : x)) };
    await s.ctx.apply([put('messages', known)]);
    await s.feed(await react(s.b, m, s.a.userId, FIRE, 5000, 3));
    expect((await s.rec(1)).reactions!.find((x) => x.u === s.b.userId)).toMatchObject({ e: FIRE });

    await s.ctx.apply([put('messages', { ...(await s.rec(1)), reactions: slots(256, 7) })]);
    await s.feed(await react(s.b, m, s.a.userId, THUMB, 6000, 4));
    const r = (await s.rec(1)).reactions!;
    expect(r).toHaveLength(256);
    expect(r.some((x) => x.u === 'u7')).toBe(false);
    expect(r.find((x) => x.u === s.b.userId)).toMatchObject({ e: THUMB });
    await s.e.stop();
  });
});

describe('views', () => {
  it('loadLatest fills the page with visible rows although reaction rows are newer; findView / outbox views exclude them; chat delete erases the intents', async () => {
    const s = await setup();
    const texts = [];
    for (let i = 1; i <= 55; i++) texts.push(await s.a.seal('m' + i, i));
    await s.feed(...texts);
    let seq = 55;
    const rx = [];
    for (let i = 0; i < 200; i++) rx.push(await react(s.b, texts[i % 55]!, s.a.userId, i % 2 ? THUMB : HEART, 1 + i, ++seq));
    await s.feed(...rx);
    const page = await s.e.loadLatest(s.chatId, 50);
    expect(page.messages).toHaveLength(50);
    expect(page.messages.every((m) => m.kind === 'text')).toBe(true);
    expect(page.hasMore).toBe(true);
    expect((await s.e.loadBefore(s.chatId, page.messages[0]!.seq!, 50)).messages.every((m) => m.kind === 'text')).toBe(true);
    expect(await s.e.findMessage(s.chatId, rx[0]!.clientMsgId)).toBeNull();
    // an intent, then the chat is erased
    await s.feed(await react(s.b, { clientMsgId: newUuid() }, s.a.userId, HEART, 1, seq + 1));
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeDefined();
    expect(await s.e.deleteChat(s.chatId)).toBe('deleted');
    expect(await s.ctx.store.getMeta(`rxintents:${s.chatId}`)).toBeUndefined();
  });
});

describe('Engine.setReaction', () => {
  /** A peer message at seq 1 and the fake server's counter moved past it: no gap, so the engine seals and sends at once (a gap would defer sealing until catch-up). */
  const target = async (s: S) => {
    const t = await s.a.seal('target', 1);
    await s.feed(t);
    (s.be as unknown as { seqs: Map<string, number> }).seqs.set(s.chatId, 1);
    return t;
  };
  async function mine(s: S, text = 'mine') {
    const id = await s.e.sendText(s.chatId, text);
    await until('sequenced', async () => (await s.view(id))?.seq != null);
    return id;
  }

  it('bad arguments and chat-level errors throw; target-level problems are outcomes', async () => {
    const s = await setup();
    const id = await mine(s);
    await expect(s.e.setReaction(s.chatId, id, 'x')).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(s.e.setReaction(s.chatId, id, '\u{1F4A9}')).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(s.e.setReaction(s.chatId, 'nope', HEART)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(s.e.setReaction('missing', id, HEART)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await s.e.setReaction(s.chatId, newUuid(), HEART)).toBe('not-found');
    const call = await s.a.seal({ v: 1, t: 'call', callId: 'x', callKey: 'k', video: false }, 50);
    await s.feed(call);
    expect(await s.e.setReaction(s.chatId, call.clientMsgId, HEART)).toBe('not-reactable');
    const gone = await s.a.seal('bye', 51);
    await s.feed(gone, await s.a.seal({ v: 1, t: 'delete', ids: [gone.clientMsgId] }, 52));
    expect(await s.e.setReaction(s.chatId, gone.clientMsgId, HEART)).toBe('not-reactable');
    s.be.holdAcks = true;
    const pending = await s.e.sendText(s.chatId, 'pending');
    expect(await s.e.setReaction(s.chatId, pending, HEART)).toBe('not-sent');
    expect(s.ctx.outbox.size).toBe(1);
    await s.e.stop();
  });

  it('queues a sender-key reaction message, shows it as pending at once, confirms it on the ack; same value is unchanged; null removes', async () => {
    const s = await setup();
    const theirs = await target(s);
    s.be.holdAcks = true;
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, HEART)).toBe('queued');
    const ob = [...s.ctx.outbox.values()];
    expect(ob).toHaveLength(1);
    expect(ob[0]!.body).toMatchObject({ v: 1, t: 'reaction', id: theirs.clientMsgId, from: s.a.userId, e: HEART });
    expect(await s.view(theirs.clientMsgId)).toMatchObject({ myReaction: { emoji: HEART, pending: true }, reactions: [{ emoji: HEART, userIds: [s.e.me.userId], mine: true }] });
    expect((await s.list()).some((m) => m.kind === ('reaction' as string))).toBe(false);
    expect(await s.e.findMessage(s.chatId, ob[0]!.clientMsgId)).toBeNull();
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, HEART)).toBe('unchanged');
    expect(s.events.some((x) => x.clientMsgIds.includes(theirs.clientMsgId))).toBe(true);
    s.be.releaseAcks();
    await until('confirmed', async () => (await s.view(theirs.clientMsgId))?.myReaction?.pending === false);
    expect(await s.view(theirs.clientMsgId)).toMatchObject({ myReaction: { emoji: HEART, pending: false }, reactions: [{ emoji: HEART, mine: true }] });
    expect(s.ctx.outbox.size).toBe(0);
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, HEART)).toBe('unchanged');
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, null)).toBe('queued');
    await until('removed', async () => (await s.view(theirs.clientMsgId))?.reactions === undefined && s.ctx.outbox.size === 0);
    expect((await s.view(theirs.clientMsgId))!.myReaction).toBeUndefined();
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, null)).toBe('unchanged');
    // my own message can be reacted to as well
    const id = await mine(s);
    expect(await s.e.setReaction(s.chatId, id, FIRE)).toBe('queued');
    await until('own msg reaction', async () => (await s.view(id))?.myReaction?.pending === false);
    await s.e.stop();
  });

  it('rapid toggling: the newest toggle wins even when an older one is sequenced last (retry after a lost frame)', async () => {
    const s = await setup(() => Date.now() - (Date.now() % 100_000)); // a frozen clock: every toggle happens "in the same millisecond"
    const theirs = await target(s);
    // the 2nd reaction frame is swallowed once (no answer); the 3rd and 4th are acked first, then the connection drops and the 2nd is re-sent LAST
    let swallowed = '';
    let release = false;
    const bodies: { e: string; at: number }[] = [];
    const seen = new Set<string>();
    s.be.intercept = (_sock, f) => {
      if (f.t !== 'send') return false;
      const ob = s.ctx.outbox.get(f.clientMsgId);
      if (!ob || ob.body.t !== 'reaction') return false;
      if (!seen.has(f.clientMsgId)) {
        seen.add(f.clientMsgId);
        bodies.push({ e: ob.body.e, at: ob.body.at });
        if (seen.size === 2) swallowed = f.clientMsgId;
      }
      return f.clientMsgId === swallowed && !release; // every copy of the 2nd frame is lost
    };
    for (const em of [HEART, THUMB, null, FIRE]) expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, em)).toBe('queued');
    await until('4 frames sent', () => bodies.length === 4);
    expect(bodies.map((b) => b.e)).toEqual([HEART, THUMB, '', FIRE]);
    expect(bodies.map((b) => b.at)).toEqual([...bodies.map((b) => b.at)].sort((x, y) => x - y));
    expect(new Set(bodies.map((b) => b.at)).size).toBe(4); // strictly increasing, even inside one millisecond
    await until('3 acked', () => s.ctx.outbox.size === 1);
    // the older toggle is still queued, but the newer confirmed one is what is shown
    expect((await s.view(theirs.clientMsgId))!.myReaction).toEqual({ emoji: FIRE, pending: false });
    expect(s.ctx.outbox.has(swallowed)).toBe(true);
    release = true;
    s.be.dropAll();
    await until('all sent', () => s.ctx.outbox.size === 0);
    expect(await s.rec(1)).toMatchObject({ reactions: [{ u: s.e.me.userId, e: FIRE }] });
    expect((await s.view(theirs.clientMsgId))!.myReaction).toEqual({ emoji: FIRE, pending: false });
    await s.e.stop();
  });

  it('a permanently refused reaction is dropped from the outbox, the display reverts and an error is emitted', async () => {
    const s = await setup();
    const theirs = await target(s);
    const errors: { code: string }[] = [];
    s.e.events.on('error', (p) => errors.push(p));
    s.be.failNext = 'forbidden';
    const before = s.events.length;
    expect(await s.e.setReaction(s.chatId, theirs.clientMsgId, HEART)).toBe('queued');
    await until('refused', () => errors.some((x) => x.code === 'REACTION_FAILED'));
    expect(s.ctx.outbox.size).toBe(0);
    expect([...(await s.ctx.store.listOutbox())]).toEqual([]);
    expect(await s.view(theirs.clientMsgId)).toMatchObject({ seq: 1 });
    expect((await s.view(theirs.clientMsgId))!.reactions).toBeUndefined();
    expect((await s.view(theirs.clientMsgId))!.myReaction).toBeUndefined();
    expect(s.events.length).toBeGreaterThan(before + 1); // queued, then reverted
    expect((await s.list()).every((m) => m.status !== 'failed')).toBe(true);
    await s.e.stop();
  });
});
