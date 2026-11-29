// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';
import { newUuid } from '../util';

describe.skipIf(!!skipReason())('S20: an ordinary member invites (group of 3: A admin, B member, C joins through B)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  const trustOf = (c: Client, chatId: string, other: Client) => c.chat(chatId).members.find((m) => m.userId === other.engine.me.userId)?.trust;

  it('B joins via A, B invites C: everybody trusts everybody as designed, talks both ways; a forged vouch from B is ignored', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const invA = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: invA.code, displayName: 'Bob' });
    await b.engine.start();
    await waitFor('A verifies B', () => trustOf(a, chatId, b) === 'verified');
    expect(b.chat(chatId).role).toBe('member');

    // B (not the admin) creates an invite; C registers through it.
    const invB = await b.engine.createInvite(chatId);
    expect(server.sql(`select created_by = '${b.engine.me.userId}' from invites where id = decode('${Buffer.from(invB.code, 'base64url').subarray(0, 16).toString('hex')}','hex')`)).toBe('t');
    await c.engine.onboard({ inviteCode: invB.code, displayName: 'Carol' });
    await c.engine.start();
    expect(c.chat(chatId).role).toBe('member');

    // B verified C by the join proof; A trusts C ONLY through B's vouch; C trusts B by fingerprint and A through B's `others` vouch.
    await waitFor('B verifies C', () => trustOf(b, chatId, c) === 'verified');
    await waitFor('A vouched for C by B', () => trustOf(a, chatId, c) === 'vouched');
    await waitFor('C verified B', () => trustOf(c, chatId, b) === 'verified');
    await waitFor('C vouched for A', () => trustOf(c, chatId, a) === 'vouched');
    expect(trustOf(a, chatId, b)).toBe('verified');
    expect(a.chat(chatId).members.find((m) => m.userId === c.engine.me.userId)!.role).toBe('member'); // no promotion
    // the group name and names travel through the member inviter
    await waitFor('titles', () => c.chat(chatId).name === 'Team' && c.chat(chatId).members.some((m) => m.name === 'Bob'));
    expect(server.sql(`select invited_by = '${b.engine.me.userId}' from chat_members where chat_id='${chatId}' and user_id='${c.engine.me.userId}'`)).toBe('t');

    // Messages both ways between all three.
    await a.engine.sendText(chatId, 'a1');
    await b.engine.sendText(chatId, 'b1');
    await c.engine.sendText(chatId, 'c1');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} sees 3`, async () => (await cl.texts(chatId)).length === 3, 30_000);
    for (const cl of [a, b, c]) expect((await cl.texts(chatId)).sort()).toEqual(['a1', 'b1', 'c1']);

    // A forged vouch from B (signed by B, a verified member) for an identity the server never joined does nothing to A or C.
    const ghostId = newUuid();
    await b.engine.internals.ctx.msgs.enqueueInternal(chatId, { v: 1, t: 'member_add', userId: ghostId, deviceId: newUuid(), fp: 'ab'.repeat(32), others: [{ userId: newUuid(), deviceId: newUuid(), fp: 'cd'.repeat(32) }] });
    await b.engine.sendText(chatId, 'after-forgery');
    for (const cl of [a, c]) await waitFor(`${cl.name} got the later text`, async () => (await cl.texts(chatId)).includes('after-forgery'), 30_000);
    for (const cl of [a, c]) {
      const ctx = cl.engine.internals.ctx;
      expect(ctx.contacts.has(ghostId)).toBe(false);
      expect(ctx.chatsvc.isChatTrusted(chatId, ghostId)).toBe(false);
      expect(cl.chat(chatId).members.length).toBe(3);
    }
    expect(server.sql(`select count(*) from chat_members where chat_id='${chatId}'`)).toBe('3');

    // A member cannot delete the admin's invite; the chat admin can delete the member's.
    const idHex = (code: string) => Buffer.from(code, 'base64url').subarray(0, 16).toString('hex');
    const revoked = (code: string) => server.sql(`select revoked_at is not null from invites where id = decode('${idHex(code)}','hex')`);
    await b.engine.revokeInvite(invA.code).catch(() => undefined);
    expect(revoked(invA.code)).toBe('f');
    await a.engine.revokeInvite(invB.code);
    expect(revoked(invB.code)).toBe('t');
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
