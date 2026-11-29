// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

const view = async (c: Client, chatId: string, id: string) => (await c.messages(chatId)).find((m) => m.clientMsgId === id);

describe.skipIf(!!skipReason())('S18a: message deletion, direct chat', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('direct: A deletes for everyone; B shows a tombstone (also when B was offline); delete for me stays local', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await waitFor('verified', () => a.chat(chatId).members.some((m) => m.trust === 'verified'));
    await sleep(500);

    const m1 = await a.engine.sendText(chatId, 'secret one');
    await waitFor('B has m1', async () => (await b.texts(chatId)).includes('secret one'));
    expect(b.chat(chatId)).toMatchObject({ unread: 1, lastMessage: { preview: 'secret one' } });
    await waitFor('m1 sequenced on A', async () => (await view(a, chatId, m1))?.seq != null);

    const res = await a.engine.deleteMessagesForEveryone(chatId, [m1]);
    expect(res).toEqual([{ clientMsgId: m1, outcome: 'deleted' }]);
    expect(await view(a, chatId, m1)).toMatchObject({ deleted: true, body: null });
    await waitFor('B tombstone', async () => (await view(b, chatId, m1))?.deleted === true);
    expect(await view(b, chatId, m1)).toMatchObject({ body: null, kind: 'unknown', senderUserId: a.engine.me.userId });
    expect(b.chat(chatId)).toMatchObject({ unread: 0, lastMessage: null });
    expect((await b.messages(chatId)).some((m) => m.kind === ('delete' as string))).toBe(false);
    // the server is blind and unchanged: it still holds the (undecryptable by it) ciphertext rows
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and client_msg_id='${m1}'`))).toBe(1);
    // B cannot delete A's message for everyone
    const m2 = await a.engine.sendText(chatId, 'second');
    await waitFor('B has m2', async () => (await b.texts(chatId)).includes('second'));
    expect((await b.engine.deleteMessagesForEveryone(chatId, [m2]))[0]!.outcome).toBe('not-own');

    // B offline: message and its delete arrive together after reconnect; the content never shows up
    b.net.goOffline();
    await waitFor('B down', () => b.engine.connectionState !== 'connected');
    const m3 = await a.engine.sendText(chatId, 'vanishing');
    await waitFor('m3 sequenced', async () => (await view(a, chatId, m3))?.seq != null);
    await a.engine.deleteMessagesForEveryone(chatId, [m3]);
    const storedBefore = b.events.filter((e) => e.type === 'stored').length;
    b.net.goOnline();
    b.env.fireOnline();
    await waitFor('B tombstone m3', async () => (await view(b, chatId, m3))?.deleted === true);
    expect(await b.texts(chatId)).not.toContain('vanishing');
    for (const e of b.events.filter((x) => x.type === 'stored').slice(storedBefore)) {
      expect(JSON.stringify(e.payload)).not.toContain('vanishing');
    }

    // delete for me on B: A still has the message, nothing was sent
    const sentBefore = b.net.outbound.filter((f) => f.t === 'send').length;
    expect((await b.engine.deleteMessagesForMe(chatId, [m2]))[0]!.outcome).toBe('deleted');
    expect((await b.messages(chatId)).some((m) => m.clientMsgId === m2)).toBe(false);
    await sleep(300);
    expect(b.net.outbound.filter((f) => f.t === 'send').length).toBe(sentBefore);
    expect(await a.texts(chatId)).toContain('second');
    for (const c of [a, b]) await c.engine.stop();
  });

});

describe.skipIf(!!skipReason())('S18b: message deletion, group', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('group of 3: a forged delete from a non-sender is ignored by everybody; the real sender can delete', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    const trust = (x: Client, o: Client) => x.chat(chatId).members.find((m) => m.userId === o.engine.me.userId)?.trust;
    await waitFor('A verifies B and C', () => trust(a, b) === 'verified' && trust(a, c) === 'verified');
    await waitFor('B/C see each other', () => !!trust(b, c) && !!trust(c, b) && trust(b, c) !== 'unverified' && trust(c, b) !== 'unverified', 30_000);

    const id = await a.engine.sendText(chatId, 'only Alice may delete me');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has it`, async () => (await cl.texts(chatId)).includes('only Alice may delete me'), 30_000);

    // C crafts a REAL, correctly signed delete naming A's message (public enqueueBody seals arbitrary bodies)
    expect((await c.engine.deleteMessagesForEveryone(chatId, [id]))[0]!.outcome).toBe('not-own');
    const forged = await c.engine.enqueueBody(chatId, { v: 1, t: 'delete', ids: [id] });
    await waitFor('forged delete reached the server', () => Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and client_msg_id='${forged}'`)) === 1);
    await sleep(800); // A and B have received and processed it by now
    for (const cl of [a, b, c]) {
      const v = await view(cl, chatId, id);
      expect(v?.deleted, `${cl.name} must keep the message`).toBeUndefined();
      expect(v?.body).toMatchObject({ t: 'text' });
    }

    await waitFor('sequenced', async () => (await view(a, chatId, id))?.seq != null);
    await a.engine.deleteMessagesForEveryone(chatId, [id]);
    for (const cl of [a, b, c]) await waitFor(`${cl.name} tombstone`, async () => (await view(cl, chatId, id))?.deleted === true, 30_000);
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
