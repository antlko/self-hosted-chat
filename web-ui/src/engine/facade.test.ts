// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { verify } from '../crypto/identity';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';

vi.setConfig({ testTimeout: 30_000 });

async function fresh() {
  const store = new MemoryStore();
  const be = new FakeBackend();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 'tok' });
  const chatId = await e.createChat('direct');
  return { e, be, store, chatId };
}

describe('public engine facade (replaces engine.internals in features)', () => {
  it('sealForFeature/openForFeature round-trip, domain-separated by feature and label, reserved names refused', async () => {
    const { e } = await fresh();
    const plain = new Uint8Array([1, 2, 3, 4]);
    const blob = await e.sealForFeature('search', 'master', plain);
    expect(blob.length).toBeGreaterThan(plain.length);
    expect([...(await e.openForFeature('search', 'master', blob))]).toEqual([...plain]);
    await expect(e.openForFeature('search', 'other', blob)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(e.openForFeature('media', 'master', blob)).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    await expect(e.sealForFeature('messages', 'x', plain)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(e.sealForFeature('Bad Name', 'x', plain)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(e.sealForFeature('search', '', plain)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
  });

  it('signWithIdentity produces a signature that verifies under the own identity key', async () => {
    const { e } = await fresh();
    const data = new TextEncoder().encode('call-signalling');
    const sig = await e.signWithIdentity(data);
    const pub = (e.internals.ctx.session.identityPub);
    expect(await verify(pub, data, sig)).toBe(true);
    expect(await verify(pub, new TextEncoder().encode('tampered'), sig)).toBe(false);
  });

  it('peerIdentityPub: unknown -> null, known -> key + device, pending key change -> null', async () => {
    const { e } = await fresh();
    expect(e.peerIdentityPub('00000000-0000-4000-8000-000000000001')).toBeNull();
    const ctx = e.internals.ctx;
    const rec = { userId: 'u1', deviceId: 'd1', identityPub: new Uint8Array(65).fill(4), trust: 'unverified' as const, firstSeenAt: 1 };
    ctx.contacts.set('u1', rec);
    expect(e.peerIdentityPub('u1')).toEqual({ identityPub: rec.identityPub, deviceId: 'd1' });
    ctx.contacts.set('u1', { ...rec, pendingChange: { identityPub: new Uint8Array(65).fill(5), deviceId: 'd2', seenAt: 2 } as never });
    expect(e.peerIdentityPub('u1')).toBeNull();
  });

  it('sendCallMessage / enqueueBody queue a sealed message through the outbox (persist before send)', async () => {
    const { e, store, chatId } = await fresh();
    const id = await e.sendCallMessage(chatId, { callId: '11111111-1111-4111-8111-111111111111', callKey: 'a2V5', video: true });
    const id2 = await e.enqueueBody(chatId, { v: 1, t: 'text', text: 'hi' } as never);
    expect((await store.listOutbox()).map((o) => o.clientMsgId)).toEqual([id, id2]);
    const msgs = (await e.loadLatest(chatId, 10)).messages;
    expect(msgs.map((m) => m.kind)).toEqual(['call', 'text']);
  });

  it('serverNow follows the server clock reported by welcome (a skewed device clock must not break call freshness)', async () => {
    const { e, be } = await fresh();
    expect(Math.abs(e.serverNow() - Date.now())).toBeLessThan(50);
    be.serverClockSkew = 90_000;
    await e.start();
    await vi.waitFor(() => expect(e.connectionState).toBe('connected'), { timeout: 10_000 });
    const d = e.serverNow() - Date.now();
    expect(d).toBeGreaterThan(89_000);
    expect(d).toBeLessThan(91_000);
    await e.stop();
  });

  it('turnCredentials goes to the API (error propagates)', async () => {
    const { e } = await fresh();
    await expect(e.turnCredentials()).rejects.toBeDefined();
  });

  it('onWipe hooks run inside logoutAndWipe before the engine store is cleared; a throwing hook never blocks; unsubscribe works', async () => {
    const { e, store } = await fresh();
    const order: string[] = [];
    let hadChatsInHook = false;
    e.onWipe(async () => {
      hadChatsInHook = (await store.listChats()).length > 0;
      order.push('a');
    });
    e.onWipe(() => {
      throw new Error('boom');
    });
    const off = e.onWipe(() => void order.push('removed'));
    off();
    await e.logoutAndWipe();
    expect(order).toEqual(['a']);
    expect(hadChatsInHook).toBe(true);
    expect(await store.listChats()).toEqual([]);
  });
});
