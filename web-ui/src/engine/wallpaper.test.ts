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

const WP = { v: 1, t: 'wallpaper', kind: 'preset', id: 'aurora', blur: 10, dim: 30, pattern: false, at: 5 } as const satisfies MessageBody;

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

describe('receiving a wallpaper row (a new message in the chat list)', () => {
  it('is listed and carried by `stored` with the envelope sender, and counts like a new message: unread, preview, activity, archived chat returns', async () => {
    const s = await setup();
    const m1 = await s.a.seal('hello', 1);
    await s.feed(m1);
    await s.e.archiveChat(s.chatId);
    const before = { ...s.e.getChat(s.chatId)! };
    const w = await s.a.seal({ ...WP }, 2);
    await s.feed(w);
    const after = s.e.getChat(s.chatId)!;
    expect(after.unread).toBe(before.unread + 1);
    expect(after.lastMessage).toMatchObject({ kind: 'wallpaper', preview: '', outgoing: false });
    expect(after.lastActivityTs).toBeGreaterThanOrEqual(before.lastActivityTs);
    expect(after.archived).toBe(false); // a new message brings the chat back
    const rows = await s.list();
    expect(rows.map((m) => m.kind)).toEqual(['text', 'wallpaper']);
    expect(rows[1]).toMatchObject({ seq: 2, clientMsgId: w.clientMsgId, senderUserId: s.a.userId, outgoing: false, state: 'ok', body: WP });
    const batch = s.stored.find((b) => b.messages.some((m) => m.seq === 2))!;
    expect(batch.messages.find((m) => m.seq === 2)).toMatchObject({ kind: 'wallpaper', senderUserId: s.a.userId, body: WP });
    await s.e.stop();
  });

  it('an unread chat: a valid row adds one unread, a malformed one is listed as unknown (never hidden) and adds none', async () => {
    const s = await setup();
    await s.feed(await s.a.seal('one', 1));
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    await s.feed(await s.a.seal({ ...WP }, 2), await s.a.seal({ ...WP, blur: 500 } as never, 3));
    expect(s.e.getChat(s.chatId)!.unread).toBe(2);
    expect(s.e.getChat(s.chatId)!.lastMessage).toMatchObject({ kind: 'wallpaper' });
    expect((await s.list()).map((m) => m.kind)).toEqual(['text', 'wallpaper', 'unknown']);
    await s.e.stop();
  });

  it('cannot be deleted for everyone or by me as a message, nor reacted to', async () => {
    const s = await setup();
    const w = await s.a.seal({ ...WP }, 1);
    await s.feed(w);
    expect(await s.e.deleteMessagesForEveryone(s.chatId, [w.clientMsgId])).toEqual([{ clientMsgId: w.clientMsgId, outcome: 'not-deletable' }]);
    expect(await s.e.setReaction(s.chatId, w.clientMsgId, '👍')).toBe('not-reactable');
    expect((await s.list()).map((m) => m.kind)).toEqual(['wallpaper']);
    await s.e.stop();
  });

  it('the unread count is what the app notifies on: a background change raises it by one', async () => {
    const s = await setup();
    await s.feed(await s.a.seal({ ...WP }, 1));
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    expect(s.e.getChat(s.chatId)!.lastMessage).toMatchObject({ kind: 'wallpaper' });
    await s.e.stop();
  });
});

describe('sending a wallpaper row (public facade)', () => {
  it('enqueueBody returns the clientMsgId, the row is the last message of the chat list (preview), is sent, never unread for the sender, and shows as an own `wallpaper` row', async () => {
    const s = await setup();
    const id = await s.e.enqueueBody(s.chatId, { ...WP });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await until('acked', async () => (await s.ctx.store.listOutbox()).length === 0);
    const row = (await s.list()).find((m) => m.clientMsgId === id)!;
    expect(row).toMatchObject({ kind: 'wallpaper', outgoing: true, senderUserId: s.e.me.userId, body: WP });
    expect(s.e.getChat(s.chatId)!.lastMessage).toMatchObject({ kind: 'wallpaper', outgoing: true });
    expect(s.e.getChat(s.chatId)!.unread).toBe(0);
    await s.e.stop();
  });

  it('a refused send fails with a code and retrySend re-queues the same item', async () => {
    const s = await setup();
    s.be.failNext = 'bad_request';
    const id = await s.e.enqueueBody(s.chatId, { ...WP });
    await until('failed', async () => (await s.list()).find((m) => m.clientMsgId === id)?.status === 'failed');
    expect((await s.list()).find((m) => m.clientMsgId === id)).toMatchObject({ kind: 'wallpaper', status: 'failed', failure: 'bad_request' });
    await s.e.retrySend(id);
    await until('sent', async () => (await s.ctx.store.listOutbox()).length === 0);
    expect((await s.list()).find((m) => m.clientMsgId === id)).toMatchObject({ kind: 'wallpaper', status: 'sent' });
    await s.e.stop();
  });
});
