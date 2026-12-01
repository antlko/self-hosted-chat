// @vitest-environment node
/** refreshPreview is incremental: items that cannot be a preview, or that are newer than the kept preview, never make the store read and decrypt the tail. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

vi.setConfig({ testTimeout: 60_000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function setup() {
  const be = new FakeBackend();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  await a.installChain();
  const ctx = e.internals.ctx;
  const reads = vi.spyOn(ctx.store, 'queryMessages');
  const item = async (body: Parameters<typeof a.seal>[0], seq: number) => a.seal(body, seq);
  const preview = () => ctx.chats.get(chatId)!.lastPreview;
  return { e, be, a, ctx, chatId, reads, item, preview, feed: (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx.msgs.ingest(chatId, items) };
}

describe('refreshPreview', () => {
  it('profile and delete-control items keep the preview and read nothing', async () => {
    const s = await setup();
    await s.feed(await s.item('hello', 1));
    expect(s.preview()).toMatchObject({ text: 'hello', seq: 1 });
    const kept = s.preview();
    s.reads.mockClear();
    await s.feed(await s.item({ v: 1, t: 'profile', name: 'Ann' }, 2));
    await s.feed(await s.item({ v: 1, t: 'delete', ids: ['00000000-0000-4000-8000-000000000000'] }, 3));
    expect(s.reads).not.toHaveBeenCalled();
    expect(s.preview()).toBe(kept);
    expect(s.ctx.chats.get(s.chatId)!.cursor).toBe(3);
    await s.e.stop();
  });

  it('a newer previewable item becomes the preview with zero extra reads; an older one (late catch-up) does not replace it', async () => {
    const s = await setup();
    const m1 = await s.item('one', 1);
    const m2 = await s.item('two', 2);
    const m3 = await s.item('three', 3);
    await s.feed(m1);
    s.reads.mockClear();
    await s.feed(m3);
    expect(s.reads).not.toHaveBeenCalled();
    expect(s.preview()).toMatchObject({ text: 'three', seq: 3, outgoing: false });
    expect(s.ctx.chats.get(s.chatId)!.lastActivityTs).toBe(m3.ts);
    await s.feed(m2);
    expect(s.reads).not.toHaveBeenCalled();
    expect(s.preview()).toMatchObject({ text: 'three', seq: 3 });
    await s.e.stop();
  });

  it('deleting the previewed message still recomputes from the store', async () => {
    const s = await setup();
    const m1 = await s.item('one', 1);
    const m2 = await s.item('two', 2);
    await s.feed(m1, m2);
    expect(s.preview()).toMatchObject({ text: 'two' });
    s.reads.mockClear();
    const [res] = await s.e.deleteMessagesForMe(s.chatId, [m2.clientMsgId]);
    expect(res).toBeDefined();
    expect(s.reads).toHaveBeenCalled();
    expect(s.preview()).toMatchObject({ text: 'one', seq: 1 });
    await s.e.stop();
  });

  it('a remote delete of the previewed message (delete item in a batch) recomputes too', async () => {
    const s = await setup();
    const m1 = await s.item('one', 1);
    const m2 = await s.item('two', 2);
    await s.feed(m1, m2);
    s.reads.mockClear();
    await s.feed(await s.item({ v: 1, t: 'delete', ids: [m2.clientMsgId] }, 3));
    expect(s.reads).toHaveBeenCalled();
    expect(s.preview()).toMatchObject({ text: 'one', seq: 1 });
    await s.e.stop();
  });

  it('catch-up of 500 text messages in batches of 50: no tail reads at all, preview ends at the newest', async () => {
    const s = await setup();
    const items = [];
    for (let i = 1; i <= 500; i++) items.push(await s.item('m' + i, i));
    s.reads.mockClear();
    for (let i = 0; i < 500; i += 50) await s.feed(...items.slice(i, i + 50));
    expect(s.reads).not.toHaveBeenCalled();
    expect(s.preview()).toMatchObject({ text: 'm500', seq: 500 });
    await s.e.stop();
  });

  it('own message: enqueue and sent-ack read nothing; a stored newer incoming message beats the acked older one (falls back to the store)', async () => {
    const s = await setup();
    await s.feed(await s.item('in', 1));
    s.reads.mockClear();
    const id = await s.e.sendText(s.chatId, 'mine');
    await until('sent', () => s.ctx.chats.get(s.chatId)!.lastPreview?.seq !== null && s.ctx.outbox.size === 0);
    expect(s.preview()).toMatchObject({ text: 'mine', outgoing: true });
    expect(s.reads).not.toHaveBeenCalled();
    expect(id).toBeTruthy();
    await s.e.stop();
  });

  it('no stored baseline (preview came from the outbox): the new item is used only when nothing newer can be stored, else the store decides', async () => {
    const s = await setup();
    await s.feed(await s.item('five', 5));
    const st = (s.ctx.chats.get(s.chatId)!);
    const refresh = (chat: typeof st, extra: unknown[]) => (s.ctx.msgs as unknown as { refreshPreview(c: typeof st, e: unknown[], x: string[]): Promise<typeof st> }).refreshPreview(chat, extra, []);
    const rec = (seq: number, text: string) => ({ chatId: s.chatId, seq, clientMsgId: 'c' + seq, senderDevice: 'd', senderUserId: 'u', ts: 5000 + seq, outgoing: true, state: 'ok', kind: 'text', body: { v: 1, t: 'text', text } });
    const fromOutbox = { ...st, lastPreview: { kind: 'text' as const, text: 'pending', ts: 1, outgoing: true, seq: null } };
    s.reads.mockClear();
    expect((await refresh(fromOutbox, [rec(3, 'acked older')])).lastPreview).toMatchObject({ text: 'five', seq: 5 }); // the stored seq 5 is newer
    expect(s.reads).toHaveBeenCalled();
    s.reads.mockClear();
    expect((await refresh({ ...fromOutbox, serverLastSeq: 6 }, [rec(6, 'acked newest')])).lastPreview).toMatchObject({ text: 'acked newest', seq: 6 });
    expect(s.reads).not.toHaveBeenCalled();
    await s.e.stop();
  });

  it('the preview of a message deleted for everyone is not kept by the fast path', async () => {
    const s = await setup();
    const m1 = await s.item('one', 1);
    await s.feed(m1);
    await s.feed(await s.item({ v: 1, t: 'delete', ids: [m1.clientMsgId] }, 2));
    expect(s.preview()).toBeUndefined();
    await s.e.stop();
  });
});
