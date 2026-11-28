// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S13: silent login, app-lock, SPK rotation policy, time-based sender-key rotation', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('end to end', async () => {
    const persistCalls: string[] = [];
    let skewA = 0;
    let skewB = 0;
    const a = await makeClient(server, { name: 'A', engine: { now: () => Date.now() + skewA } });
    const b = await makeClient(server, {
      name: 'B',
      engine: { now: () => Date.now() + skewB, storage: { persist: async () => (persistCalls.push('persist'), true) }, spkPolicy: { checkEveryMs: 100 } },
    });
    const chatId = await pair(server, a, b);
    expect(persistCalls).toEqual(['persist']); // called (guarded) once after onboarding
    await a.engine.sendText(chatId, 'hello');
    await waitFor('B hello', async () => (await b.texts(chatId)).length === 1);

    // ---- silent re-login: cookie gone, identity in the store ----
    await a.engine.stop();
    a.net.cookie = '';
    a.net.requests.length = 0;
    const a2 = await makeClient(server, { name: 'A2', store: a.store, net: a.net, engine: { now: () => Date.now() + skewA } });
    expect(a2.engine.sessionState).toBe('ready');
    await a2.engine.start();
    await waitFor('A2 online', () => a2.engine.connectionState === 'connected');
    expect(a.net.requests).toContain('POST /api/auth/challenge');
    expect(a.net.requests).toContain('POST /api/auth/login');
    // REST 401 -> transparent re-auth
    server.sql(`delete from sessions where device_id='${a2.engine.me.deviceId}'`);
    a.net.requests.length = 0;
    expect((await a2.engine.createChat('group', 'x')).length).toBe(36);
    expect(a.net.requests.filter((r) => r === 'POST /api/auth/login').length).toBe(1);
    // WS reconnect after a server-side session wipe
    server.sql(`delete from sessions where device_id='${a2.engine.me.deviceId}'`);
    a.net.requests.length = 0;
    a.net.dropSockets();
    await waitFor('A2 re-logged in and reconnected', () => a.net.requests.includes('POST /api/auth/login') && a2.engine.connectionState === 'connected');

    // ---- app-lock ----
    await b.engine.enableAppLock('correct horse battery');
    expect(b.engine.appLockEnabled).toBe(true);
    const dev = (await b.store.getMeta<{ ldkWrapped?: Uint8Array; ldkLock?: Uint8Array }>('device'))!;
    expect(dev.ldkWrapped).toBeUndefined(); // device-key wrapped copy removed
    expect(new DataView(dev.ldkLock!.buffer, dev.ldkLock!.byteOffset).getUint32(1)).toBe(1000); // test iterations (default is 600000, unit-tested)
    await b.engine.lock();
    expect(b.engine.sessionState).toBe('locked');
    const b2 = await makeClient(server, { name: 'B2', store: b.store, net: b.net, engine: { now: () => Date.now() + skewB, spkPolicy: { checkEveryMs: 100 } } });
    expect(b2.engine.sessionState).toBe('locked');
    await expect(b2.engine.start()).rejects.toMatchObject({ code: 'LOCKED' });
    await expect(b2.engine.unlock('wrong passphrase')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect(b2.engine.sessionState).toBe('locked');
    await b2.engine.unlock('correct horse battery');
    expect(b2.engine.sessionState).toBe('ready');
    await b2.engine.start();
    await waitFor('B2 online', () => b2.engine.connectionState === 'connected');
    await a2.engine.sendText(chatId, 'after-unlock'); // needs the LDK-encrypted receiver chain
    await waitFor('B2 reads', async () => (await b2.texts(chatId)).includes('after-unlock'));

    // ---- SPK rotation policy: older than 7 days -> new prekey published; retired one kept 30 days ----
    const sess = b2.engine.internals.ctx.session;
    expect(sess.latestSpk.keyId).toBe(1);
    skewB = 8 * 86_400_000;
    await waitFor('SPK 2 published', () => sess.latestSpk.keyId === 2);
    expect(server.sql(`select count(*) from signed_prekeys where device_id='${b2.engine.me.deviceId}'`)).toBe('2');
    expect(sess.spks.find((s) => s.keyId === 1)!.retiredAt).toBeDefined();
    expect(sess.spks.length).toBe(2);
    // A refreshes the stale bundle (after > 24 h) and seals the next SKD to SPK 2; B opens it with the right private key.
    skewA = 2 * 86_400_000;
    await a2.engine.internals.ctx.keys.rotateNow(chatId, 'manual');
    await a2.engine.sendText(chatId, 'sealed-to-spk2');
    await waitFor('B2 reads message of the new chain', async () => (await b2.texts(chatId)).includes('sealed-to-spk2'));
    expect(a2.engine.internals.ctx.contacts.get(b2.engine.me.userId)!.spk!.keyId).toBe(2);
    // retired private key is deleted 30 days after retirement
    skewB = 8 * 86_400_000 + 31 * 86_400_000;
    await waitFor('SPK 1 pruned', () => !sess.spks.some((k) => k.keyId === 1));
    expect(sess.spks.map((k) => k.keyId).sort()).toEqual([2, 3]); // 31 days later the policy also rotated again (SPK 2 is > 7 days old)

    // ---- time-based sender-key rotation (7 days) ----
    const skBefore = a2.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId;
    skewA = 10 * 86_400_000;
    await a2.engine.sendText(chatId, 'after-7-days');
    expect(a2.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId).not.toBe(skBefore);
    expect(a2.events.filter((e) => e.type === 'rotation').map((e) => (e.payload as { reason: string }).reason)).toContain('periodic-time');
    await waitFor('B2 reads rotated chain message', async () => (await b2.texts(chatId)).includes('after-7-days'));
    await sleep(100);
    for (const x of [a2, b2]) await x.engine.stop();
  });
});
