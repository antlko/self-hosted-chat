// @vitest-environment node
/** ADR-011: the app version travels in the sealed profile: sent once per build per chat, stored on the receiver, never overwritten by an older payload. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import type { OutboxRecord } from '../store/types';
import type { ProfileBody } from './body';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { TestTimers } from './test-timers.test-util';

vi.setConfig({ testTimeout: 60_000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
const ctxOf = (e: Engine) => e.internals.ctx;
type Ver = { tag: string; build: string } | undefined;

async function mk(store: MemoryStore, be: FakeBackend, timers: TestTimers, appVersion: Ver): Promise<Engine> {
  return Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30, lockIterations: 1000, minIterations: 1000, timers, now: timers.now, ...(appVersion ? { appVersion } : {}) });
}
const online = (e: Engine) => until('online', () => e.connectionState === 'connected' && ctxOf(e).msgs.ready());
/** Every profile body this engine sent into any chat (stored + still queued). */
async function sentProfiles(e: Engine): Promise<ProfileBody[]> {
  const out: ProfileBody[] = [...ctxOf(e).outbox.values()].filter((o: OutboxRecord) => o.body.t === 'profile').map((o) => o.body as ProfileBody);
  for (const id of ctxOf(e).chats.keys()) for (const m of await ctxOf(e).store.queryMessages(id, { limit: 500, order: 'asc' })) if (m.outgoing && m.body?.t === 'profile') out.push(m.body as ProfileBody);
  return out;
}

describe('sending the version', () => {
  it('every profile carries app + short build; a new build re-announces once per chat; the same build sends nothing', async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const timers = new TestTimers();
    let e = await mk(store, be, timers, { tag: 'v1.7.1', build: 'a1b2c3d4e5f60718' });
    await e.onboard({ setupToken: 't' });
    for (let i = 0; i < 2; i++) {
      const id = await e.createChat('direct');
      await addPeer(e, id);
      const next = { ...ctxOf(e).chats.get(id)!, lastActivityTs: 1000 + i };
      await ctxOf(e).apply([put('chats', next)]);
      ctxOf(e).chats.set(id, next);
    }
    await e.start();
    await online(e);
    await e.setProfile({ name: 'Me' });
    await until('drained', async () => ctxOf(e).outbox.size === 0 && (await sentProfiles(e)).length >= 2);
    const first = await sentProfiles(e);
    expect(first.length).toBe(2);
    for (const b of first) expect(b).toMatchObject({ name: 'Me', app: 'v1.7.1', b: 'a1b2c3d4' });
    // the build-id bump is idempotent: the same build after a restart sends nothing more
    await e.stop();
    e = await mk(store, be, timers, { tag: 'v1.7.1', build: 'a1b2c3d4e5f60718' });
    await e.start();
    await online(e);
    await sleep(150);
    expect((await sentProfiles(e)).length).toBe(2);
    // a new build: exactly one light item per chat, carrying the new version, no photo
    await e.stop();
    e = await mk(store, be, timers, { tag: 'v1.8.0', build: 'ffeeddccbbaa9988' });
    await e.start();
    await online(e);
    await until('re-announced', async () => (await sentProfiles(e)).length >= 4);
    await until('drained', () => ctxOf(e).outbox.size === 0);
    await sleep(150);
    const all = await sentProfiles(e);
    expect(all.length).toBe(4);
    const fresh = all.filter((b) => b.app === 'v1.8.0');
    expect(fresh.length).toBe(2);
    for (const b of fresh) {
      expect(b.b).toBe('ffeeddcc');
      expect(b.avatar).toBeUndefined();
    }
    // and not again for the same build
    await e.stop();
    e = await mk(store, be, timers, { tag: 'v1.8.0', build: 'ffeeddccbbaa9988' });
    await e.start();
    await online(e);
    await sleep(150);
    expect((await sentProfiles(e)).length).toBe(4);
    await e.stop();
  });

  it('an engine without appVersion announces nothing (no `app` field)', async () => {
    const be = new FakeBackend();
    const e = await mk(new MemoryStore(), be, new TestTimers(), undefined);
    await e.onboard({ setupToken: 't' });
    const id = await e.createChat('direct');
    await addPeer(e, id);
    await e.start();
    await online(e);
    await e.setProfile({ name: 'Me' });
    await until('sent', async () => (await sentProfiles(e)).length >= 1);
    for (const b of await sentProfiles(e)) expect('app' in b).toBe(false);
    await e.stop();
  });
});

describe('receiving the version', () => {
  it('stores app + build + time, shows them in MemberView, keeps them when a later profile has none, and updates them when it changes', async () => {
    const be = new FakeBackend();
    const store = new MemoryStore();
    const e = await mk(store, be, new TestTimers(), undefined);
    await e.onboard({ setupToken: 't' });
    const id = await e.createChat('direct');
    const peer = await addPeer(e, id);
    await peer.installChain();
    await e.start();
    await online(e);
    const view = () => e.listChats().find((c) => c.chatId === id)!.members.find((m) => !m.self)!;
    expect(view().app).toBeUndefined(); // never announced: an older app

    const p1 = await peer.seal({ v: 1, t: 'profile', name: 'Bob', app: 'v1.7.1', b: 'a1b2c3d4' } as never, 1);
    p1.ts = 1000;
    await ctxOf(e).msgs.ingest(id, [p1]);
    await until('applied', () => ctxOf(e).contacts.get(peer.userId)?.app === 'v1.7.1');
    let ct = ctxOf(e).contacts.get(peer.userId)!;
    expect(ct).toMatchObject({ app: 'v1.7.1', appBuild: 'a1b2c3d4', appAt: 1000 });
    expect(view().app).toEqual({ tag: 'v1.7.1', build: 'a1b2c3d4' });

    const p2 = await peer.seal({ v: 1, t: 'profile', name: 'Bobby' }, 2); // an older client's payload
    p2.ts = 2000;
    await ctxOf(e).msgs.ingest(id, [p2]);
    await until('renamed', () => ctxOf(e).contacts.get(peer.userId)!.name === 'Bobby');
    expect(ctxOf(e).contacts.get(peer.userId)).toMatchObject({ app: 'v1.7.1', appBuild: 'a1b2c3d4', appAt: 1000 });

    const p3 = await peer.seal({ v: 1, t: 'profile', name: 'Bobby', app: 'v1.8.0', b: '11223344' } as never, 3); // only the version changed
    p3.ts = 3000;
    await ctxOf(e).msgs.ingest(id, [p3]);
    await until('updated', () => ctxOf(e).contacts.get(peer.userId)?.app === 'v1.8.0');
    ct = ctxOf(e).contacts.get(peer.userId)!;
    expect(ct).toMatchObject({ appBuild: '11223344', appAt: 3000 });
    expect(view().app).toEqual({ tag: 'v1.8.0', build: '11223344' });
    // survives a store round trip (it is part of the contact record, so a wiped store / erase removes it with the contact)
    const stored = await store.listContacts();
    expect(stored.find((c) => c.userId === peer.userId)?.app).toBe('v1.8.0');
    await e.stop();
  });

  it('a contact whose version is news to us gets our version back once (their old build may have dropped our first announcement), and only once', async () => {
    const be = new FakeBackend();
    const e = await mk(new MemoryStore(), be, new TestTimers(), { tag: 'v1.7.1', build: 'a1b2c3d4e5f60718' });
    await e.onboard({ setupToken: 't' });
    const id = await e.createChat('direct');
    const peer = await addPeer(e, id);
    await peer.installChain();
    await e.start();
    await online(e);
    const queued: ProfileBody[] = [];
    const orig = ctxOf(e).msgs.enqueueInternal.bind(ctxOf(e).msgs);
    vi.spyOn(ctxOf(e).msgs, 'enqueueInternal').mockImplementation((chatId, body, opts) => {
      if (body.t === 'profile') queued.push(body);
      return orig(chatId, body, opts);
    });
    await e.setProfile({ name: 'Me' });
    await until('first announcement', () => queued.length === 1);
    // the peer's message is injected with a high seq: the fake server numbers our own items from 1
    const p1 = await peer.seal({ v: 1, t: 'profile', name: 'Bob', app: 'v1.8.0', b: '11223344' } as never, 100);
    p1.ts = 1000;
    await ctxOf(e).msgs.ingest(id, [p1]);
    await until('answered', () => queued.length === 2);
    for (const b of queued) expect(b).toMatchObject({ app: 'v1.7.1', b: 'a1b2c3d4' });
    // the same version again is not news: no third profile
    const p2 = await peer.seal({ v: 1, t: 'profile', name: 'Bob', app: 'v1.8.0', b: '11223344' } as never, 101);
    p2.ts = 2000;
    await ctxOf(e).msgs.ingest(id, [p2]);
    await sleep(300);
    expect(queued.length).toBe(2);
    await e.stop();
  });

  it('the answer to a contact that updated carries our photo (a peer on an old build may have dropped it)', async () => {
    const PHOTO = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, ...[...'upd-photo'].map((c) => c.charCodeAt(0)), 0xff, 0xd9));
    const be = new FakeBackend();
    const e = await mk(new MemoryStore(), be, new TestTimers(), { tag: 'v1.9.2', build: 'a1b2c3d4e5f60718' });
    await e.onboard({ setupToken: 't' });
    const id = await e.createChat('direct');
    const peer = await addPeer(e, id);
    await peer.installChain();
    await e.start();
    await online(e);
    const queued: ProfileBody[] = [];
    const orig = ctxOf(e).msgs.enqueueInternal.bind(ctxOf(e).msgs);
    vi.spyOn(ctxOf(e).msgs, 'enqueueInternal').mockImplementation((chatId, body, opts) => {
      if (body.t === 'profile') queued.push(body);
      return orig(chatId, body, opts);
    });
    await e.setProfile({ name: 'Me', avatar: PHOTO });
    await until('first announcement', () => queued.length >= 1);
    const before = queued.length;
    const p1 = await peer.seal({ v: 1, t: 'profile', name: 'Bob', app: 'v1.10.0', b: '55667788' } as never, 100);
    p1.ts = 1000;
    await ctxOf(e).msgs.ingest(id, [p1]);
    await until('answered', () => queued.length === before + 1);
    expect(queued[queued.length - 1]!.avatar).toBe(PHOTO);
    await e.stop();
  });

  it('a hostile value never reaches the contact; the name still applies', async () => {
    const be = new FakeBackend();
    const e = await mk(new MemoryStore(), be, new TestTimers(), undefined);
    await e.onboard({ setupToken: 't' });
    const id = await e.createChat('direct');
    const peer = await addPeer(e, id);
    await peer.installChain();
    await e.start();
    await online(e);
    const p = await peer.seal({ v: 1, t: 'profile', name: 'Eve', app: '<script>alert(1)</script>', b: 'zz zz' } as never, 1);
    p.ts = 1000;
    await ctxOf(e).msgs.ingest(id, [p]);
    await until('applied', () => ctxOf(e).contacts.get(peer.userId)?.name === 'Eve');
    expect(ctxOf(e).contacts.get(peer.userId)!.app).toBeUndefined();
    await e.stop();
  });
});
