// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

vi.setConfig({ testTimeout: 30_000 }); // CPU-heavy tests run in parallel workers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

describe('pending-decrypt back-pressure (no permanent loss past the cap)', () => {
  it('messages beyond the cap are not stored, the delivered cursor stops before them, and they are pulled again once the backlog drains', async () => {
    const be = new FakeBackend();
    const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, maxPending: 5 });
    await e.onboard({ setupToken: 't' });
    const chatId = await e.createChat('group', 'G');
    await e.start();
    await until('online', () => e.connectionState === 'connected');
    const peer = await addPeer(e, chatId); // trusted, but its sender key never arrived
    const items = [];
    for (let i = 1; i <= 8; i++) items.push(await peer.seal(`m${i}`, i));
    const errors: string[] = [];
    e.events.on('error', (p) => errors.push(p.code));
    await e.internals.ctx.msgs.ingest(chatId, items);
    expect(e.internals.ctx.chats.get(chatId)!.cursor).toBe(5); // 6..8 were not stored: cursor (hello cursor + ack) stops at 5
    expect((await e.loadLatest(chatId, 20)).messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(errors).toContain('PENDING_BACKLOG');
    await sleep(60);
    const acks = be.frames.filter((f) => f.t === 'ack').map((f) => (f as { deliveredSeq: number }).deliveredSeq);
    expect(Math.max(...acks)).toBe(5);

    // the sender key arrives: the backlog decrypts and the engine asks for what it held back
    const syncsBefore = be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length;
    await peer.installChain();
    await e.internals.ctx.msgs.retryPending(chatId);
    expect((await e.loadLatest(chatId, 20)).messages.every((m) => m.state === 'ok')).toBe(true);
    await until('pull of the held-back range', () => be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length > syncsBefore);
    expect(be.frames.filter((f) => f.t === 'sync_more').at(-1)).toMatchObject({ chatId, afterSeq: 5 });
    await e.internals.ctx.msgs.ingest(chatId, items.slice(5));
    expect(e.internals.ctx.chats.get(chatId)!.cursor).toBe(8);
    expect((await e.loadLatest(chatId, 20)).messages.map((m) => (m.body as { text: string }).text)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
    await e.stop();
  });
});
