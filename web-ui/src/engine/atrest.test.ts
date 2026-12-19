// @vitest-environment node
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { openIdbStore } from '../store/idb';
import type { LocalStore } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { dumpIdb, leaks } from './atrest.test-util';

vi.setConfig({ testTimeout: 30_000 }); // CPU-heavy tests run in parallel workers

const MARKERS = ['MARKER-TEXT-7731', 'MARKER-DRAFT-7731', 'MARKER-NAME-7731', 'MARKER-GROUP-7731', 'MARKER-PEERNAME-7731', 'MARKER-INBOUND-7731'];

async function scenario(raw: LocalStore, be: FakeBackend) {
  const mk = () => Engine.create({ store: raw, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000, ackDebounceMs: 5 });
  const e = await mk();
  await e.onboard({ setupToken: 't', displayName: 'MARKER-NAME-7731', appLock: { passphrase: 'pw pw pw pw pw pw' } });
  const chatId = await e.createChat('group', 'MARKER-GROUP-7731');
  await e.start();
  for (let i = 0; i < 500 && e.connectionState !== 'connected'; i++) await new Promise((r) => setTimeout(r, 10));
  await e.sendText(chatId, 'MARKER-TEXT-7731');
  await e.setDraft(chatId, 'MARKER-DRAFT-7731');
  const peer = await addPeer(e, chatId);
  await peer.installChain();
  await e.internals.ctx.msgs.ingest(chatId, [await peer.seal('MARKER-INBOUND-7731', 50)]);
  await e.internals.ctx.chatsvc.applyProfile(peer.userId, 'MARKER-PEERNAME-7731');
  await new Promise((r) => setTimeout(r, 50));
  return { e, chatId, mk };
}

describe('encryption at rest (field-level, LDK-derived subkey)', () => {
  it('in-memory store: no plaintext marker anywhere, and the engine still reads everything back', async () => {
    const raw = new MemoryStore();
    const { e, chatId } = await scenario(raw, new FakeBackend());
    const msgs = (await e.loadLatest(chatId, 20)).messages;
    expect(msgs.some((m) => (m.body as { text?: string })?.text === 'MARKER-TEXT-7731')).toBe(true);
    expect(msgs.some((m) => (m.body as { text?: string })?.text === 'MARKER-INBOUND-7731')).toBe(true);
    expect(e.getChat(chatId)!.draft).toBe('MARKER-DRAFT-7731');
    expect(e.getChat(chatId)!.name).toBe('MARKER-GROUP-7731');
    expect((await e.getProfile())!.name).toBe('MARKER-NAME-7731');
    expect(e.getChat(chatId)!.members.some((m) => m.name === 'MARKER-PEERNAME-7731')).toBe(true);
    const snap = raw.snapshot();
    for (const m of MARKERS) expect(leaks(snap, m), `plaintext ${m} found in raw store`).toBe(false);
    // sanity: the scanner does find plaintext when it is there
    expect(leaks({ x: new TextEncoder().encode('..MARKER-TEXT-7731..') }, 'MARKER-TEXT-7731')).toBe(true);
    await e.stop();
  });

  it('IndexedDB store: no plaintext marker in any object store', async () => {
    const factory = new IDBFactory();
    const raw = await openIdbStore('atrest', factory, IDBKeyRange);
    const { e } = await scenario(raw, new FakeBackend());
    const dump = await dumpIdb(factory, 'atrest');
    for (const m of MARKERS) expect(leaks(dump, m), `plaintext ${m} found in IndexedDB`).toBe(false);
    await e.stop();
  });

  it('lock() drops all in-memory state; unlock() reloads it; blobs are bound to their record', async () => {
    const raw = new MemoryStore();
    const be = new FakeBackend();
    const { e, chatId, mk } = await scenario(raw, be);
    expect(e.internals.ctx.keys.senders.size).toBeGreaterThan(0);
    await e.lock();
    const ctx = e.internals.ctx;
    expect(e.sessionState).toBe('locked');
    expect([ctx.chats.size, ctx.members.size, ctx.contacts.size, ctx.outbox.size, ctx.drafts.size, ctx.keys.senders.size]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(e.listChats()).toEqual([]);
    await expect(ctx.store.listOutbox()).resolves.toBeDefined(); // metadata still readable...
    await expect(ctx.store.getSetting('profile')).rejects.toBeDefined(); // ...sealed fields are not, without the LDK
    await expect(e.unlock('nope')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await e.unlock('pw pw pw pw pw pw');
    expect(e.listChats().map((c) => c.chatId)).toEqual([chatId]);
    expect(e.getChat(chatId)!.draft).toBe('MARKER-DRAFT-7731');
    // swapping a sealed field between records fails authentication (AAD = table + primary key)
    const stored = await raw.queryMessages(chatId, { limit: 10, order: 'asc' });
    expect(stored.length).toBeGreaterThanOrEqual(2);
    const [a, b] = [stored[0]!, stored[stored.length - 1]!];
    await raw.apply([{ op: 'put', table: 'messages', value: { ...b, _s: (a as unknown as { _s: Uint8Array })._s } as never }]);
    await expect(e.internals.ctx.store.getMessage(chatId, b.seq)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    const e2 = await mk();
    expect(e2.sessionState).toBe('locked');
    expect(e.appLockStatus).toEqual({ enabled: true, locked: false });
    await e.stop();
  });
});
