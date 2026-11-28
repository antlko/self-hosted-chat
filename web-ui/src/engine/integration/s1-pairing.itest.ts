// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EngineError } from '../errors';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S1: setup token, invite, join, verified, fingerprint hard stop', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('admin registers with the setup token, invite joins a second user, both Verified; wrong fp prefix hard-stops', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    expect(a.engine.sessionState).toBe('unregistered');

    // A bad setup token is refused with a typed error and leaves the engine unregistered.
    await expect(a.engine.onboard({ setupToken: 'nope' })).rejects.toMatchObject({ code: 'REGISTRATION_REJECTED' });
    expect(a.engine.sessionState).toBe('unregistered');

    const chatId = await pair(server, a, b);
    expect(a.engine.sessionState).toBe('ready');
    expect(a.engine.me.role).toBe('admin');
    expect(b.engine.me.role).toBe('user');

    // Server side: two users, two devices, direct chat with 2 active members.
    expect(server.sql('select count(*) from users')).toBe('2');
    expect(server.sql(`select count(*) from chat_members where chat_id='${chatId}' and left_at is null`)).toBe('2');

    // Both see the peer as Verified (A via join proof, B via fingerprint prefix).
    await waitFor('A verifies B', () => a.chat(chatId).members.find((m) => !m.self)?.trust === 'verified');
    expect(b.chat(chatId).members.find((m) => !m.self)!.trust).toBe('verified');
    expect(a.chat(chatId).waitingForJoin).toBe(false);
    expect(a.chat(chatId).kind).toBe('direct');

    // Safety numbers agree on both sides.
    const sa = await a.engine.getSafetyNumber(b.engine.me.userId);
    const sb = await b.engine.getSafetyNumber(a.engine.me.userId);
    expect(sa.digits).toBe(sb.digits);
    expect(sa.digits).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(sa.trust).toBe('verified');
    expect(await b.engine.verifyContact(a.engine.me.userId, sa.qrPayload)).toBe(true);
    expect(await b.engine.verifyContact(a.engine.me.userId, 'sn1:' + '0'.repeat(60))).toBe(false);

    // Names travel only inside encrypted profile messages.
    await waitFor('names exchanged', () => a.chat(chatId).title === 'Bob' && b.chat(chatId).title === 'Alice');

    // Fingerprint prefix mismatch: tamper with the prefix inside a fresh code. Nothing is registered, typed hard stop.
    const inv = await a.engine.createInvite(chatId).catch(() => undefined);
    void inv; // direct chat invite already used once; create a group for the tamper test
    const g = await a.engine.createChat('group', 'G');
    const good = await a.engine.createInvite(g);
    const raw = good.code; // base64url(inviteId||secret||fpPrefix)
    const buf = Buffer.from(raw, 'base64url');
    buf[40] ^= 0xff; // flip a byte of the fp prefix
    const bad = buf.toString('base64url');
    const c = await makeClient(server, { name: 'C' });
    const usersBefore = server.sql('select count(*) from users');
    const err = await c.engine.onboard({ inviteCode: bad }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EngineError);
    expect((err as EngineError).code).toBe('INVITE_FP_MISMATCH');
    expect(c.engine.sessionState).toBe('unregistered');
    expect(server.sql('select count(*) from users')).toBe(usersBefore);
    expect(server.sql(`select uses from invites where id = decode('${Buffer.from(raw, 'base64url').subarray(0, 16).toString('hex')}','hex')`)).toBe('0');
    // Already-registered users hit the same stop on join.
    await expect(b.engine.joinWithInvite(bad)).rejects.toMatchObject({ code: 'INVITE_FP_MISMATCH' });
    // Malformed code.
    await expect(b.engine.previewInvite('short')).rejects.toMatchObject({ code: 'BAD_INVITE' });
    // The good code still works afterwards.
    expect((await b.engine.joinWithInvite(good.code)).length).toBe(36);
    await a.engine.stop();
    await b.engine.stop();
  });
});
