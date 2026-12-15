// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeClient, skipReason, startServer, waitFor, type ServerHandle } from './harness';

/**
 * Regression: an existing member seals a message just before it learns about a joiner (here: it is offline while the joiner joins, then its
 * queued message is sequenced AFTER the join). The joiner cannot read it (the chain it receives starts later) and it was never meant for it:
 * it must not show up as a failed row. A message sealed after the sender learned about the joiner must still be readable.
 */
describe.skipIf(!!skipReason())('S32: message sealed before the sender knew the joiner', () => {
  let server: ServerHandle;
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server?.stop();
  });

  it('joiner shows no failed row; later messages arrive', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await waitFor('A sees B', () => a.chat(chatId).members.find((m) => m.userId === b.engine.me.userId)?.trust === 'verified');
    await a.engine.sendText(chatId, 'warmup');
    await waitFor('B has warmup', async () => (await b.messages(chatId)).some((m) => m.state === 'ok' && m.kind === 'text'));

    // B is the sender: it goes offline, C joins through A's invite, B's message is sealed without C and sequenced after the join.
    b.net.goOffline();
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    await waitFor('A sees C', () => a.chat(chatId).members.some((m) => m.userId === c.engine.me.userId));
    void b.engine.sendText(chatId, 'pre-join');
    b.net.goOnline();
    await waitFor('A has pre-join', async () => (await a.messages(chatId)).some((m) => m.state === 'ok' && m.kind === 'text' && (m.body as { text: string }).text === 'pre-join'));
    await b.engine.sendText(chatId, 'after-join');
    await waitFor('C has after-join', async () => (await c.messages(chatId)).some((m) => m.state === 'ok' && m.kind === 'text' && (m.body as { text: string }).text === 'after-join'), 40_000);
    await waitFor('C settled', async () => (await c.messages(chatId)).every((m) => m.state !== 'pending-decrypt'));
    const bad = (await c.messages(chatId)).filter((m) => m.state === 'failed' || m.state === 'pending-decrypt');
    expect(bad.map((m) => `${m.seq}/${m.reason ?? ''}`)).toEqual([]);
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
