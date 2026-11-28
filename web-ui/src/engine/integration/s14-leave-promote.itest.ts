// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S14: leave, rotation on leave, admin promotion, no call relay in groups', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('members leaving rotate keys; the last admin leaving promotes someone; call frames are not relayed in groups', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'A' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'G');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'B' });
    await b.engine.start();
    await waitFor('A trusts B', () => a.chat(chatId).members.some((m) => m.userId === b.engine.me.userId && m.trust === 'verified'));
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'C' });
    await c.engine.start();
    await waitFor('A trusts C', () => a.chat(chatId).members.some((m) => m.userId === c.engine.me.userId && m.trust === 'verified'));
    await waitFor('B vouched C', () => b.chat(chatId).members.some((m) => m.userId === c.engine.me.userId && m.trust === 'vouched'));
    await b.engine.sendText(chatId, 'hi');
    await waitFor('all see hi', async () => (await a.texts(chatId)).length === 1 && (await c.texts(chatId)).length === 1);

    // call relay is for DIRECT chats only (S7 fix): between two members of a group it is refused, nothing is delivered
    const got: { fromUser: string; callId: string }[] = [];
    b.engine.events.on('call', (p) => got.push(p));
    a.engine.sendCallSignal(b.engine.me.userId, 'call-1', new Uint8Array([1, 2, 3, 250]));
    await b.engine.sendText(chatId, 'after-call'); // round trip through the same server: the relay frame would have arrived by now
    await waitFor('round trip', async () => (await a.texts(chatId)).includes('after-call'));
    expect(got).toEqual([]);

    // C leaves: closed for C, mandatory rotation for A and B.
    const skA = a.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId;
    await c.engine.leaveChat(chatId);
    expect(c.chat(chatId).state).toBe('left');
    await waitFor('A rotated on leave', () => a.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'leave'));
    expect(a.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId).not.toBe(skA);
    await waitFor('B rotated on leave', () => b.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'leave'));
    expect(a.chat(chatId).members.find((m) => m.userId === c.engine.me.userId)!.left).toBe(true);
    await a.engine.sendText(chatId, 'after leave');
    await waitFor('B reads', async () => (await b.texts(chatId)).includes('after leave'));
    expect(await c.texts(chatId)).toEqual(['hi', 'after-call']); // nothing sent after C left

    // last admin leaves: the server promotes B; B can then invite.
    expect(b.chat(chatId).role).toBe('member');
    await a.engine.leaveChat(chatId);
    await waitFor('B promoted', () => b.chat(chatId).role === 'admin');
    expect(b.chat(chatId).members.find((m) => m.userId === a.engine.me.userId)!.left).toBe(true);
    expect((await b.engine.createInvite(chatId)).code).toHaveLength(64);
    await waitFor('B rotated for the remaining members', () => b.events.filter((e) => e.type === 'rotation').length >= 2);
    for (const x of [a, b, c]) await x.engine.stop();
  });
});
