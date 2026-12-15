// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { FakeWorker } from '../sync/fake-worker.test-util';
import { createWorkerDecryptBackend } from '../sync/worker-backend';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

vi.setConfig({ testTimeout: 60_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

describe('long catch-up through the worker backend', () => {
  it('a 450-message page is stored complete and in order, progress is reported, and the worker did the decrypting', async () => {
    const be = new FakeBackend();
    const backend = createWorkerDecryptBackend({ create: () => new FakeWorker('ok'), minItems: 0 });
    const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, decrypt: backend });
    await e.onboard({ setupToken: 't' });
    const chatId = await e.createChat('group', 'G');
    await e.start();
    await until('online', () => e.connectionState === 'connected');
    const peer = await addPeer(e, chatId);
    await peer.installChain();
    const items = [];
    const N = 450;
    for (let i = 1; i <= N; i++) items.push(await peer.seal(`m${i}`, i));
    const seen: number[] = [];
    e.events.on('catchUp', (p) => seen.push(p.outstanding));
    await e.internals.ctx.msgs.ingest(chatId, items);
    expect(e.internals.ctx.chats.get(chatId)!.cursor).toBe(N);
    const page = await e.loadLatest(chatId, N);
    expect(page.messages.map((m) => (m.body as { text: string }).text)).toEqual(items.map((_, i) => `m${i + 1}`));
    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(seen[0]).toBeGreaterThan(200); // the strip would show
    expect(seen.at(-1)).toBe(0);
    expect(seen).toEqual([...seen].sort((a, b) => b - a)); // monotonic progress
    expect(e.catchUpOutstanding).toBe(0);
    expect(backend.mode).toBe('worker'); // the worker did the work
    await e.stop();
    backend.terminate();
  });
});
