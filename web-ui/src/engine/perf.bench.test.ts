// @vitest-environment node
/** Engine-side timings with 1000 chats (MemoryStore + FakeBackend, node). NOT browser frame times. Asserts counts, never wall time. Numbers: docs/TESTING.md. */
import { describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openIdbStore } from '../store/idb';
import { put, type MemberRecord } from '../store/types';
import { addPeer } from './peer.test-util';
import { seedEngine } from './seed.test-util';

vi.setConfig({ testTimeout: 120_000 });
const N = 1000;
const ms = (t: number) => `${t.toFixed(1)} ms`;

describe('1000 chats: engine-side numbers', () => {
  it('boot read of members: one read per chat (old) vs listAllMembers (new), on IndexedDB (fake-indexeddb)', async () => {
    const s = await openIdbStore('bench', new IDBFactory(), IDBKeyRange);
    const ops = [];
    for (let i = 0; i < N; i++) for (const u of ['a', 'b']) ops.push(put('members', { chatId: 'c' + i, userId: u, deviceId: 'd', identityPub: new Uint8Array(65), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false } as MemberRecord));
    await s.apply(ops);
    let t = performance.now();
    const old = new Map<string, MemberRecord[]>();
    for (let i = 0; i < N; i++) old.set('c' + i, await s.listMembers('c' + i));
    const tOld = performance.now() - t;
    t = performance.now();
    const all = await s.listAllMembers();
    const tNew = performance.now() - t;
    expect(all).toEqual(old);
    console.log(`[bench] boot members read (idb): per-chat ${ms(tOld)} -> listAllMembers ${ms(tNew)}`);
  });

  it('hello with 1000 equal chat_states, one message event, listChats', async () => {
    const sd = await seedEngine(N, { start: true });
    const ctx = sd.e.internals.ctx;
    const store = ctx.store;
    ctx.rereadSender = false; // what a browser with Web Locks does: sender chains stay cached
    const applySpy = vi.spyOn(store, 'apply');
    const digest = vi.spyOn(crypto.subtle, 'digest');
    let emits = 0;
    sd.e.events.on('chats', () => emits++);
    let t = performance.now();
    await ctx.chatsvc.loadState();
    console.log(`[bench] loadState (memory store, ${N} chats): ${ms(performance.now() - t)}`);
    applySpy.mockClear();
    digest.mockClear();
    emits = 0;
    t = performance.now();
    for (let i = 0; i < N; i++) await ctx.chatsvc.applyChatState(sd.stateOf(i));
    const tHello = performance.now() - t;
    console.log(`[bench] hello, ${N} equal chat_states: ${ms(tHello)}; store.apply calls ${applySpy.mock.calls.length}, digests ${digest.mock.calls.length}, chats events ${emits}`);
    // second hello (a reconnect in the same session): everything unchanged, parked messages already looked at
    applySpy.mockClear();
    t = performance.now();
    for (let i = 0; i < N; i++) await ctx.chatsvc.applyChatState(sd.stateOf(i));
    console.log(`[bench] second hello, ${N} equal chat_states: ${ms(performance.now() - t)}; store.apply calls ${applySpy.mock.calls.length}`);
    expect(applySpy).not.toHaveBeenCalled();

    // chat list: cold build, warm (all cached), after ONE message event; "uncached" = what every flush cost before the cache (build all + sort)
    const build = (id: string) => (ctx.chatsvc as unknown as { build(id: string, c: unknown): unknown }).build(id, ctx.chats.get(id));
    t = performance.now();
    for (let i = 0; i < 20; i++) [...ctx.chats.keys()].map(build);
    const tUncached = (performance.now() - t) / 20;
    t = performance.now();
    sd.e.listChats();
    const tCold = performance.now() - t;
    t = performance.now();
    for (let i = 0; i < 20; i++) sd.e.listChats();
    const tWarm = (performance.now() - t) / 20;
    const p = await addPeer(sd.e, sd.chats[0]!.chatId);
    await p.installChain();
    const reads = vi.spyOn(ctx.store, 'queryMessages');
    const before = new Map(sd.e.listChats().map((c) => [c.chatId, c]));
    t = performance.now();
    await ctx.msgs.ingest(sd.chats[0]!.chatId, [await p.seal('hello', 1)]);
    const tIngest = performance.now() - t;
    t = performance.now();
    const after = sd.e.listChats();
    const tOne = performance.now() - t;
    expect(after.filter((c) => c !== before.get(c.chatId)).map((c) => c.chatId)).toEqual([sd.chats[0]!.chatId]);
    console.log(`[bench] listChats ${N} chats: uncached rebuild ${ms(tUncached)}; cold ${ms(tCold)}; warm ${ms(tWarm)}; after one message event ${ms(tOne)}; the message itself (ingest incl. preview) ${ms(tIngest)}, store tail reads ${reads.mock.calls.length}`);
    await sd.e.stop();
  });
});
