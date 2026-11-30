// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import type { TextBody } from './body';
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
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  const b = await addPeer(e, chatId);
  await a.installChain();
  await b.installChain();
  const ctx = e.internals.ctx;
  const feed = (cid: string, ...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(cid, items);
  return { e, chatId, a, b, ctx, feed };
}

describe('replies and forwards through the engine', () => {
  it('stores reply / fwd fields of received messages and returns them in the views; old-format text is unchanged', async () => {
    const s = await setup();
    const m1 = await s.a.seal('original', 1);
    await s.feed(s.chatId, m1);
    await s.feed(
      s.chatId,
      await s.b.seal({ v: 1, t: 'text', text: 'answer', reply: { id: m1.clientMsgId, from: s.a.userId, seq: 1 }, fwd: { name: ' Carol‮ ' } } as TextBody, 2),
      await s.b.seal('plain old message', 3),
    );
    const views = (await s.e.loadLatest(s.chatId, 10)).messages;
    expect(views[1]!.body).toEqual({ v: 1, t: 'text', text: 'answer', reply: { id: m1.clientMsgId, from: s.a.userId, seq: 1 }, fwd: { name: 'Carol' } });
    expect(views[2]!.body).toEqual({ v: 1, t: 'text', text: 'plain old message' });
    await s.e.stop();
  });

  it('a malformed reply never hides the message', async () => {
    const s = await setup();
    await s.feed(s.chatId, await s.a.seal({ v: 1, t: 'text', text: 'still here', reply: { id: 5, from: {} }, fwd: 'x' } as unknown as TextBody, 1));
    expect((await s.e.loadLatest(s.chatId, 10)).messages[0]!.body).toEqual({ v: 1, t: 'text', text: 'still here' });
    await s.e.stop();
  });

  it('findMessage: stored, queued (no seq yet), tombstone, deleted-for-me, unknown, other chat', async () => {
    const s = await setup();
    const m1 = await s.a.seal('target', 1);
    const m2 = await s.a.seal('gone for all', 2);
    const m3 = await s.a.seal('gone for me', 3);
    await s.feed(s.chatId, m1, m2, m3);
    await s.feed(s.chatId, await s.a.seal({ v: 1, t: 'delete', ids: [m2.clientMsgId] }, 4));
    await s.e.deleteMessagesForMe(s.chatId, [m3.clientMsgId]);

    expect(await s.e.findMessage(s.chatId, m1.clientMsgId)).toMatchObject({ seq: 1, senderUserId: s.a.userId, kind: 'text' });
    expect(await s.e.findMessage(s.chatId, m2.clientMsgId)).toMatchObject({ deleted: true, body: null, senderUserId: s.a.userId });
    expect(await s.e.findMessage(s.chatId, m3.clientMsgId)).toBeNull();
    expect(await s.e.findMessage(s.chatId, newUuid())).toBeNull();
    expect(await s.e.findMessage(s.chatId, 'x'.repeat(500))).toBeNull();

    // another chat cannot resolve it
    const other = await s.e.createChat('group', 'H');
    expect(await s.e.findMessage(other, m1.clientMsgId)).toBeNull();
    await expect(s.e.findMessage('no-such-chat', m1.clientMsgId)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // own queued message (seq null) is found too
    const id = await s.e.sendText(s.chatId, 'mine');
    expect(await s.e.findMessage(s.chatId, id)).toMatchObject({ seq: null, outgoing: true });
    await s.e.stop();
  });

  it('sendText validates reply / fwd and queues them in the body', async () => {
    const s = await setup();
    const target = newUuid();
    const id = await s.e.sendText(s.chatId, 'hi', { reply: { id: target, from: s.a.userId, seq: 4 }, fwd: { name: '  Dana  ' } });
    const queued = (await s.e.loadLatest(s.chatId, 10)).messages.find((m) => m.clientMsgId === id)!;
    expect(queued.body).toEqual({ v: 1, t: 'text', text: 'hi', reply: { id: target, from: s.a.userId, seq: 4 }, fwd: { name: 'Dana' } });
    expect(() => s.e.sendText(s.chatId, 'hi', { reply: { id: 'nope', from: 'u' } })).toThrow(/invalid reply/);
    expect(() => s.e.sendText(s.chatId, 'hi', { fwd: { name: '\u0000' } })).toThrow(/invalid reply or forward/);
    await s.e.stop();
  });
});
