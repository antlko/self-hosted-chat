// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

const N = 20_000;

describe(`perf: ingest and paginate ${N} messages (real crypto, sealed store)`, () => {
  it('reports timings and keeps order/uniqueness', async () => {
    const be = new FakeBackend();
    const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true });
    await e.onboard({ setupToken: 't' });
    const chatId = await e.createChat('group', 'G');
    const peer = await addPeer(e, chatId);
    await peer.installChain();

    let t = performance.now();
    const items = [];
    for (let i = 1; i <= N; i++) items.push(await peer.seal(`message number ${i}`, i));
    const sealMs = performance.now() - t;

    t = performance.now();
    for (let i = 0; i < N; i += 500) await e.internals.ctx.msgs.ingest(chatId, items.slice(i, i + 500));
    const ingestMs = performance.now() - t;
    expect(e.internals.ctx.chats.get(chatId)!.cursor).toBe(N);

    t = performance.now();
    let page = await e.loadLatest(chatId, 50);
    const latestMs = performance.now() - t;
    expect(page.messages.length).toBe(50);
    t = performance.now();
    let total = page.messages.length;
    let pages = 0;
    let firstSeq = page.messages[0]!.seq!;
    while (page.hasMore) {
      page = await e.loadBefore(chatId, firstSeq, 30);
      pages++;
      total += page.messages.length;
      expect(page.messages.at(-1)!.seq).toBe(firstSeq - 1); // contiguous, newest page first
      firstSeq = page.messages[0]!.seq!;
    }
    const pageMs = performance.now() - t;
    expect(total).toBe(N);
    console.log(`[perf ${N}] seal(test data) ${sealMs.toFixed(0)} ms | ingest+decrypt+commit ${ingestMs.toFixed(0)} ms (${((ingestMs / N) * 1000).toFixed(0)} us/msg) | loadLatest(50) ${latestMs.toFixed(1)} ms | ${pages} pages of 30 back to seq 1: ${pageMs.toFixed(0)} ms (${(pageMs / pages).toFixed(2)} ms/page)`);
    expect(latestMs).toBeLessThan(1000);
  }, 600_000);
});
