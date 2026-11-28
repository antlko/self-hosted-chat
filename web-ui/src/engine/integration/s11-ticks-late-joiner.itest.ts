// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, ownStatuses, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S11: ticks with a member who joined later', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('later joiners and left members never distort the tick state of older messages', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await waitFor('B trusted by A', () => a.chat(chatId).members.some((m) => m.userId === b.engine.me.userId && m.trust === 'verified'));
    await sleep(400);

    await a.engine.sendText(chatId, 'm1');
    await waitFor('m1 delivered (only B is a member)', async () => (await ownStatuses(a, chatId)).join() === 'delivered');

    // C joins later. Its cursors start at its joinedSeq (>= m1.seq): counting it would wrongly turn m1 into "read".
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    await waitFor('A trusts C', () => a.chat(chatId).members.some((m) => m.userId === c.engine.me.userId && m.trust === 'verified'));
    await sleep(600);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered']);
    // ... also with the authoritative joinedSeq from a fresh chat_state
    a.engine.reconnect();
    await waitFor('A reconnected', () => a.engine.connectionState === 'connected' && a.net.wsOpened >= 2);
    await sleep(600);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered']);
    const cJoined = Number(server.sql(`select joined_seq from chat_members where chat_id='${chatId}' and user_id='${c.engine.me.userId}'`));
    const m1Seq = (await a.messages(chatId)).find((m) => m.kind === 'text')!.seq!;
    expect(cJoined).toBeGreaterThanOrEqual(m1Seq);
    expect(a.chat(chatId).members.find((m) => m.userId === c.engine.me.userId)).toBeDefined();

    // m2 with C offline: B delivers, C does not => still one check.
    c.net.goOffline();
    await waitFor('C offline', () => c.engine.connectionState !== 'connected');
    await a.engine.sendText(chatId, 'm2');
    await waitFor('B has m2', async () => (await b.texts(chatId)).includes('m2'));
    await sleep(500);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered', 'sent']);

    c.net.goOnline();
    c.env.fireOnline();
    await waitFor('C has m2', async () => (await c.texts(chatId)).includes('m2'));
    await waitFor('m2 delivered', async () => (await ownStatuses(a, chatId)).join() === 'delivered,delivered');
    expect(await c.texts(chatId)).toEqual(['m2']); // joined later: no m1

    // m3: B and C both offline-ish; C leaves -> a left member no longer holds back the ticks.
    c.net.goOffline();
    await waitFor('C offline again', () => c.engine.connectionState !== 'connected');
    await a.engine.sendText(chatId, 'm3');
    await waitFor('B has m3', async () => (await b.texts(chatId)).includes('m3'));
    await sleep(400);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered', 'delivered', 'sent']);
    await a.engine.removeMember(chatId, c.engine.me.userId);
    await waitFor('m3 delivered after removal', async () => (await ownStatuses(a, chatId)).join() === 'delivered,delivered,delivered');

    // read: any eligible member reading is enough (accent)
    b.engine.setOpenChat(chatId);
    const m3Seq = (await a.messages(chatId)).filter((m) => m.kind === 'text').at(-1)!.seq!;
    b.engine.reportViewed(chatId, m3Seq);
    await waitFor('all read', async () => (await ownStatuses(a, chatId)).join() === 'read,read,read');
    for (const x of [a, b, c]) await x.engine.stop();
  });
});
