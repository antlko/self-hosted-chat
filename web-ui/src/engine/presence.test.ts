// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';

vi.setConfig({ testTimeout: 30_000 });

const waitFor = async (what: string, fn: () => unknown | Promise<unknown>, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn()) return;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

const PEER = '00000000-0000-4000-8000-0000000000aa';

async function started(be = new FakeBackend()) {
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 'tok' });
  return { e, be };
}

describe('presence in the engine', () => {
  it('loads on connect, follows presence frames, emits events and hides everything while disconnected', async () => {
    const be = new FakeBackend();
    be.presencePeers = [{ userId: PEER, online: false, lastSeenAt: '2026-03-01T10:05:00Z' }];
    const { e } = await started(be);
    const events: string[][] = [];
    e.events.on('presence', (p) => events.push(p.userIds));
    expect(e.presenceOf(PEER)).toBeUndefined(); // not connected yet
    await e.start();
    await waitFor('loaded', () => e.presenceOf(PEER));
    expect(e.presenceOf(PEER)).toEqual({ online: false, lastSeenAt: Date.parse('2026-03-01T10:05:00Z') });
    expect(events.flat()).toContain(PEER);

    be.inject({ t: 'presence', userId: PEER, online: true, lastSeenAt: null });
    await waitFor('online', () => e.presenceOf(PEER)?.online === true);
    be.inject({ t: 'presence', userId: PEER, online: false, lastSeenAt: '2026-03-01T10:09:00Z' });
    await waitFor('offline', () => e.presenceOf(PEER)?.online === false);
    expect(e.presenceOf(PEER)?.lastSeenAt).toBe(Date.parse('2026-03-01T10:09:00Z'));

    // disconnected: nothing stale-looking is shown
    be.down = true;
    be.dropAll();
    await waitFor('disconnected', () => e.connectionState !== 'connected');
    expect(e.presenceOf(PEER)).toBeUndefined();
    await e.stop();
  });

  it('a peer who hides (online:false, lastSeenAt:null) shows no text source; a reconnect reloads the list', async () => {
    const be = new FakeBackend();
    be.presencePeers = [{ userId: PEER, online: true, lastSeenAt: null }];
    const { e } = await started(be);
    await e.start();
    await waitFor('loaded', () => e.presenceOf(PEER)?.online);
    be.inject({ t: 'presence', userId: PEER, online: false, lastSeenAt: null });
    await waitFor('hidden', () => e.presenceOf(PEER)?.online === false);
    expect(e.presenceOf(PEER)?.lastSeenAt).toBeNull();
    const gets = be.presenceGets;
    be.dropAll();
    await waitFor('reloaded after reconnect', () => be.presenceGets > gets && e.presenceOf(PEER)?.online === true);
    await e.stop();
  });

  it('setShowPresence(false) tells the server, clears everything and ignores frames; true loads again', async () => {
    const be = new FakeBackend();
    be.presencePeers = [{ userId: PEER, online: true, lastSeenAt: null }];
    const { e } = await started(be);
    await e.start();
    await waitFor('loaded', () => e.presenceOf(PEER));
    expect(await e.getShowPresence()).toBe(true);

    await e.setShowPresence(false);
    expect(be.presencePuts).toEqual([false]);
    expect(e.presenceOf(PEER)).toBeUndefined();
    expect(await e.getShowPresence()).toBe(false);
    be.inject({ t: 'presence', userId: PEER, online: true, lastSeenAt: null }); // a hiding client must not show anything even if sent
    await new Promise((r) => setTimeout(r, 50));
    expect(e.presenceOf(PEER)).toBeUndefined();
    expect(await e.getPresence()).toEqual([]);

    await e.setShowPresence(true);
    expect(be.presencePuts).toEqual([false, true]);
    expect(e.presenceOf(PEER)?.online).toBe(true);
    await e.stop();
  });
});
