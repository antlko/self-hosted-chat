// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import type { MessageRecord } from '../store/types';
import { decodeBody, encodeBody } from './body';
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

async function setup() {
  const be = new FakeBackend();
  const stored: MessageRecord[] = [];
  const store = new MemoryStore();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, onMessagesStored: (b) => stored.push(...b.messages) });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  const b = await addPeer(e, chatId);
  await a.installChain();
  await b.installChain();
  const deleted: { mode: string; seqs: number[]; mediaIds: string[] }[] = [];
  e.events.on('deleted', (p) => deleted.push(p));
  const ctx = e.internals.ctx;
  const feed = (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(chatId, items);
  const rec = async (seq: number) => (await ctx.store.getMessage(chatId, seq))!;
  const list = async () => (await e.loadLatest(chatId, 50)).messages;
  return { e, be, chatId, a, b, ctx, stored, deleted, feed, rec, list, store };
}

describe('decodeBody: delete', () => {
  const dec = (o: unknown) => decodeBody(encodeBody(o as never));
  const id = () => newUuid();
  it('accepts 1..50 uuid ids', () => {
    const ids = [id(), id()];
    expect(dec({ v: 1, t: 'delete', ids })).toEqual({ v: 1, t: 'delete', ids });
    expect(dec({ v: 1, t: 'delete', ids: Array.from({ length: 50 }, id) })).toMatchObject({ t: 'delete' });
  });
  it('anything else is unknown and never throws', () => {
    const bad: unknown[] = [
      { v: 1, t: 'delete' },
      { v: 1, t: 'delete', ids: [] },
      { v: 1, t: 'delete', ids: Array.from({ length: 51 }, id) },
      { v: 1, t: 'delete', ids: ['nope'] },
      { v: 1, t: 'delete', ids: [id().toUpperCase()] },
      { v: 1, t: 'delete', ids: [1] },
      { v: 1, t: 'delete', ids: [null] },
      { v: 1, t: 'delete', ids: 'x' },
      { v: 1, t: 'delete', ids: { length: 1 } },
      { v: 1, t: 'delete', ids: [id(), 7] },
    ];
    for (const b of bad) expect(dec(b)).toEqual({ v: 1, t: 'unknown' });
  });
});

describe('receiving deletes', () => {
  it('applies a delete only from the target sender; others (member, other chat) are ignored', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello from A', 1);
    await s.feed(m1);
    // B (another member) tries to delete A's message
    await s.feed(await s.b.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 2));
    expect((await s.rec(1)).body).toMatchObject({ t: 'text' });
    expect((await s.rec(1)).deleted).toBeUndefined();
    // a member of ANOTHER chat names the same id
    const chat2 = await s.e.createChat('group', 'H');
    const c = await addPeer(s.e, chat2);
    await c.installChain();
    await s.ctx.msgs.ingest(chat2, [await c.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 1)]);
    expect((await s.rec(1)).deleted).toBeUndefined();
    // A itself
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 3));
    const r = await s.rec(1);
    expect(r).toMatchObject({ deleted: 'all', body: null, kind: 'unknown', state: 'ok', clientMsgId: m1.clientMsgId, senderDevice: s.a.deviceId });
    expect(r.envelope).toBeUndefined();
    // the raw (sealed) row no longer carries the encrypted body either
    expect(await s.store.getMessage(s.chatId, 1)).not.toHaveProperty('_s');
    expect(await s.store.getMessage(s.chatId, 1)).toMatchObject({ body: null });
    const views = await s.list();
    expect(views.map((v) => v.seq)).toEqual([1]); // the delete messages themselves are never listed
    expect(views[0]).toMatchObject({ deleted: true, body: null });
    expect(s.deleted).toHaveLength(1);
    await s.e.stop();
  });

  it('a delete that arrives before its target is applied when the target comes, checking the real sender', async () => {
    const s = await setup();
    const mine = await s.a.seal('A late', 2);
    const forged = await s.b.seal('B own', 4);
    const del = await s.a.seal({ v: 1, t: 'delete', ids: [mine.clientMsgId, forged.clientMsgId] }, 1);
    await s.feed(del);
    expect((await s.ctx.store.getMeta<unknown[]>(`delintents:${s.chatId}`))!).toHaveLength(2);
    await s.feed(mine, await s.b.seal('x', 3), forged);
    expect((await s.rec(2)).deleted).toBe('all');
    expect(await s.rec(4)).toMatchObject({ state: 'ok', body: { t: 'text' } }); // A cannot delete B's message by naming its id early
    expect((await s.rec(4)).deleted).toBeUndefined();
    expect(await s.ctx.store.getMeta(`delintents:${s.chatId}`)).toBeUndefined();
    // the late target never reached the search/notification hook with its content
    expect(s.stored.map((m) => m.seq)).not.toContain(2);
    await s.e.stop();
  });

  it('a delete of a target that is still pending-decrypt waits for the decrypt, then tombstones', async () => {
    const s = await setup();
    const c = await addPeer(s.e, s.chatId); // sender key not installed yet
    const target = await c.seal('secret', 1);
    await s.feed(target);
    expect((await s.rec(1)).state).toBe('pending-decrypt');
    await c.installChain();
    await s.feed(await c.seal({ v: 1, t: 'delete', ids: [target.clientMsgId] }, 2));
    expect((await s.rec(1)).state).toBe('pending-decrypt'); // not trusted-verified yet: nothing applied on the strength of the server's `from`
    await s.ctx.msgs.retryPending(s.chatId);
    expect(await s.rec(1)).toMatchObject({ deleted: 'all', body: null, state: 'ok' });
    expect((await s.rec(1)).envelope).toBeUndefined();
    expect(await s.ctx.store.listPending(s.chatId)).toEqual([]);
    expect(s.stored.map((m) => m.seq)).not.toContain(1);
    await s.e.stop();
  });

  it('replaying the original after the tombstone does not restore it', async () => {
    const s = await setup();
    const m1 = await s.a.seal('keep me secret', 1);
    await s.feed(m1);
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 2));
    await s.feed(m1);
    await s.ctx.msgs.onMsg({ t: 'msg', chatId: s.chatId, seq: 1, from: m1.from, clientMsgId: m1.clientMsgId, envelope: m1.envelope, ts: m1.ts });
    await s.ctx.msgs.retryPending(s.chatId);
    expect(await s.rec(1)).toMatchObject({ deleted: 'all', body: null });
    await s.e.stop();
  });

  it('deletes of non-deletable kinds are ignored', async () => {
    const s = await setup();
    const call = await s.a.seal({ v: 1, t: 'call', callId: 'x', callKey: 'k', video: false }, 1);
    const meta = await s.a.seal({ v: 1, t: 'meta', op: 'name', name: 'N' }, 2);
    await s.feed(call, meta);
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [call.clientMsgId, meta.clientMsgId] }, 3));
    expect((await s.rec(1)).body).toMatchObject({ t: 'call' });
    expect((await s.rec(2)).body).toMatchObject({ t: 'meta' });
    await s.e.stop();
  });

  it('deleting the last message falls back to the previous preview and fixes unread', async () => {
    const s = await setup();
    const m1 = await s.a.seal('first', 1);
    const m2 = await s.a.seal('second', 2);
    await s.feed(m1, m2);
    expect(s.e.getChat(s.chatId)).toMatchObject({ unread: 2, lastMessage: { preview: 'second' } });
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m2.clientMsgId] }, 3));
    expect(s.e.getChat(s.chatId)).toMatchObject({ unread: 1, lastMessage: { preview: 'first' } });
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 4));
    const c = s.e.getChat(s.chatId)!;
    expect(c.unread).toBe(0);
    expect(c.lastMessage).toBeNull();
    // the delete messages never count for unread
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [newUuid()] }, 5));
    expect(s.e.getChat(s.chatId)!.unread).toBe(0);
    await s.e.stop();
  });

  it('the intent store is bounded per sender and holds no foreign ids forever', async () => {
    const s = await setup();
    let seq = 0;
    for (let i = 0; i < 6; i++) await s.feed(await s.b.seal({ v: 1, t: 'delete', ids: Array.from({ length: 50 }, () => newUuid()) }, ++seq));
    const intents = (await s.ctx.store.getMeta<{ device: string }[]>(`delintents:${s.chatId}`))!;
    expect(intents.length).toBe(100);
    // a hostile member cannot push out another member's intents
    const mine = await s.a.seal('mine', 2000);
    await s.feed(await s.a.seal({ v: 1, t: 'delete', ids: [mine.clientMsgId] }, ++seq));
    for (let i = 0; i < 3; i++) await s.feed(await s.b.seal({ v: 1, t: 'delete', ids: Array.from({ length: 50 }, () => newUuid()) }, ++seq));
    const after = (await s.ctx.store.getMeta<{ id: string; device: string }[]>(`delintents:${s.chatId}`))!;
    expect(after.filter((x) => x.device === s.b.deviceId).length).toBe(100);
    expect(after.some((x) => x.id === mine.clientMsgId)).toBe(true);
    await s.e.stop();
  });
});

describe('local deletes', () => {
  it('delete for me hides the row durably, fixes unread/preview, announces the removal and survives re-ingest', async () => {
    const s = await setup();
    const m1 = await s.a.seal('one', 1);
    const m2 = await s.a.seal('two', 2);
    await s.feed(m1, m2);
    const res = await s.e.deleteMessagesForMe(s.chatId, [m2.clientMsgId, newUuid()]);
    expect(res.map((r) => r.outcome)).toEqual(['deleted', 'not-found']);
    expect(s.be.frames.filter((f) => f.t === 'send')).toEqual([]); // nothing is sent
    expect((await s.list()).map((m) => m.seq)).toEqual([1]);
    expect(s.e.getChat(s.chatId)).toMatchObject({ unread: 1, lastMessage: { preview: 'one' } });
    expect(await s.rec(2)).toMatchObject({ deleted: 'me', body: null });
    expect(s.deleted).toEqual([expect.objectContaining({ mode: 'me', seqs: [2] })]);
    expect(await s.e.pendingIndexRemovals()).toEqual([{ chatId: s.chatId, seqs: [2] }]);
    await s.e.ackIndexRemovals(s.chatId, [2]);
    expect(await s.e.pendingIndexRemovals()).toEqual([]);
    await s.feed(m2);
    await s.ctx.msgs.onMsg({ t: 'msg', chatId: s.chatId, seq: 2, from: m2.from, clientMsgId: m2.clientMsgId, envelope: m2.envelope, ts: m2.ts });
    expect((await s.list()).map((m) => m.seq)).toEqual([1]);
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    // paging skips hidden rows without losing the others
    const page = await s.e.loadBefore(s.chatId, 3, 1);
    expect(page.messages.map((m) => m.seq)).toEqual([1]);
    expect(await s.e.deleteMessagesForMe(s.chatId, [m2.clientMsgId])).toEqual([{ clientMsgId: m2.clientMsgId, outcome: 'not-found' }]);
    await s.e.stop();
  });

  it('delete for me refuses system messages; bad arguments throw', async () => {
    const s = await setup();
    const call = await s.a.seal({ v: 1, t: 'call', callId: 'x', callKey: 'k', video: true }, 1);
    await s.feed(call);
    expect((await s.e.deleteMessagesForMe(s.chatId, [call.clientMsgId]))[0]!.outcome).toBe('not-deletable');
    await expect(s.e.deleteMessagesForMe(s.chatId, [])).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(s.e.deleteMessagesForMe('nope', ['x'])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await s.e.stop();
  });

  it('delete for everyone: own sequenced messages only; queued through the outbox; tombstone appears at once', async () => {
    const s = await setup();
    const mine = await s.e.sendText(s.chatId, 'mine');
    await until('sequenced', async () => (await s.list()).some((m) => m.clientMsgId === mine && m.seq !== null));
    const theirs = await s.a.seal('theirs', 2);
    await s.feed(theirs);
    s.be.holdAcks = true;
    const pending = await s.e.sendText(s.chatId, 'pending');
    const res = await s.e.deleteMessagesForEveryone(s.chatId, [theirs.clientMsgId, pending, mine, newUuid()]);
    expect(res.map((r) => r.outcome)).toEqual(['not-own', 'not-sent', 'deleted', 'not-found']);
    const v = (await s.list()).find((m) => m.clientMsgId === mine)!;
    expect(v).toMatchObject({ deleted: true, body: null, kind: 'unknown' });
    expect((await s.list()).find((m) => m.clientMsgId === theirs.clientMsgId)!.deleted).toBeUndefined();
    // the delete message is in the outbox (hidden from the list) and goes out
    const ob = [...s.ctx.outbox.values()].find((o) => o.body.t === 'delete')!;
    expect(ob.body).toEqual({ v: 1, t: 'delete', ids: [mine] });
    expect((await s.list()).some((m) => m.kind === ('delete' as string))).toBe(false);
    await until('delete sent', () => s.be.received.some((r) => r.clientMsgId === ob.clientMsgId));
    expect(s.e.getChat(s.chatId)!.lastMessage?.preview).toBe('pending'); // outbox message is the newest previewable
    await s.e.stop();
  });

  it('a delete queued offline is resent byte-for-byte and the local tombstone survives a restart', async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const mk = () => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
    let e = await mk();
    await e.onboard({ setupToken: 't' });
    const chatId = await e.createChat('direct');
    await e.start();
    await until('online', () => e.connectionState === 'connected');
    const id = await e.sendText(chatId, 'oops');
    await until('seq', async () => (await e.loadLatest(chatId, 5)).messages.some((m) => m.seq !== null));
    be.down = true;
    be.dropAll();
    await until('offline', () => e.connectionState !== 'connected');
    expect((await e.deleteMessagesForEveryone(chatId, [id]))[0]!.outcome).toBe('deleted');
    await e.stop();
    e = await mk();
    expect((await e.loadLatest(chatId, 5)).messages[0]).toMatchObject({ deleted: true, body: null });
    expect([...e.internals.ctx.outbox.values()].map((o) => o.body.t)).toEqual(['delete']);
    be.down = false;
    await e.start();
    await until('delete delivered', () => be.received.some((r) => r.clientMsgId !== id));
    await e.stop();
  });
});
