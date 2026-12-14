// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import type { MessageBody } from './body';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import type { StoredBatch } from './types';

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
  const store = new MemoryStore();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  await a.installChain();
  const ctx = e.internals.ctx;
  const feed = (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(chatId, items);
  const list = async () => (await e.loadLatest(chatId, 500)).messages;
  const stored: StoredBatch[] = [];
  e.events.on('stored', (b) => stored.push(b));
  return { e, be, chatId, a, ctx, feed, list, stored };
}

const pinOf = (id: string, from: string, seq: number, on = true, at = 5) => ({ v: 1, t: 'pin', id, from, seq, on, at }) as const satisfies MessageBody;

describe('receiving a pin row (weight 0, ADR-013)', () => {
  it('is listed and carried by `stored`, but adds no unread, no preview, no activity and does not bring an archived chat back', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    await s.feed(m1);
    await s.e.archiveChat(s.chatId);
    const before = { ...s.e.getChat(s.chatId)! };
    const body = pinOf(m1.clientMsgId, s.a.userId, 1);
    const p = await s.a.seal({ ...body }, 2);
    await s.feed(p);
    const after = s.e.getChat(s.chatId)!;
    expect(after.unread).toBe(before.unread);
    expect(after.lastMessage).toEqual(before.lastMessage);
    expect(after.lastMessage).toMatchObject({ kind: 'text' });
    expect(after.lastActivityTs).toBe(before.lastActivityTs);
    expect(after.archived).toBe(true);
    const rows = await s.list();
    expect(rows.map((m) => m.kind)).toEqual(['text', 'pin']);
    expect(rows[1]).toMatchObject({ seq: 2, clientMsgId: p.clientMsgId, senderUserId: s.a.userId, outgoing: false, state: 'ok', body });
    const batch = s.stored.find((b) => b.messages.some((m) => m.seq === 2))!;
    expect(batch.messages.find((m) => m.seq === 2)).toMatchObject({ kind: 'pin', senderUserId: s.a.userId, body });
    await s.e.stop();
  });

  it('a malformed pin is listed as unknown and adds no unread either', async () => {
    const s = await setup();
    const m1 = await s.a.seal('one', 1);
    await s.feed(m1);
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    await s.feed(await s.a.seal(pinOf(m1.clientMsgId, s.a.userId, 1), 2), await s.a.seal({ ...pinOf(m1.clientMsgId, s.a.userId, 0) } as never, 3));
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    expect((await s.list()).map((m) => m.kind)).toEqual(['text', 'pin', 'unknown']);
    await s.e.stop();
  });

  it('cannot be deleted for everyone nor reacted to', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    const p = await s.a.seal(pinOf(m1.clientMsgId, s.a.userId, 1), 2);
    await s.feed(m1, p);
    expect(await s.e.deleteMessagesForEveryone(s.chatId, [p.clientMsgId])).toEqual([{ clientMsgId: p.clientMsgId, outcome: 'not-deletable' }]);
    expect(await s.e.setReaction(s.chatId, p.clientMsgId, '👍')).toBe('not-reactable');
    expect((await s.list()).map((m) => m.kind)).toEqual(['text', 'pin']);
    await s.e.stop();
  });

  it('a row that was undecryptable first and decrypts later is still listed and carried by `stored` as a pin', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    await s.feed(m1);
    const p = await s.a.seal(pinOf(m1.clientMsgId, s.a.userId, 1), 2);
    const p2 = await s.a.seal(pinOf(m1.clientMsgId, s.a.userId, 1, false, 6), 3);
    await s.feed(p2); // out of order: seq 3 arrives before seq 2, then seq 2 fills the gap
    await s.feed(p);
    const rows = await s.list();
    expect(rows.map((m) => [m.seq, m.kind])).toEqual([[1, 'text'], [2, 'pin'], [3, 'pin']]);
    const kinds = s.stored.flatMap((b) => b.messages.filter((m) => m.kind === 'pin').map((m) => m.seq)).sort();
    expect(kinds).toEqual([2, 3]);
    await s.e.stop();
  });
});

describe('sending a pin row (public facade)', () => {
  it('enqueueBody sends it, it is listed as an own pin row, never unread, and does not become the chat-list preview', async () => {
    const s = await setup();
    // no row is fed first: the fake backend would assign the own message the same seq as a hand-fed peer row
    const body = pinOf('123e4567-e89b-42d3-a456-426614174000', s.a.userId, 1);
    const id = await s.e.enqueueBody(s.chatId, { ...body });
    await until('acked', async () => (await s.list()).find((m) => m.clientMsgId === id)?.status === 'sent');
    const row = (await s.list()).find((m) => m.clientMsgId === id)!;
    expect(row).toMatchObject({ kind: 'pin', outgoing: true, senderUserId: s.e.me.userId, body });
    expect(s.e.getChat(s.chatId)!.lastMessage).toBeNull();
    expect(s.e.getChat(s.chatId)!.unread).toBe(0);
    await s.e.stop();
  });
});
