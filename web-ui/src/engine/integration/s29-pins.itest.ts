// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Client, type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S29: pin body (weight 0)', () => {
  let server: ServerHandle; // one fresh server per test: the setup token registers only one first user
  beforeEach(async () => {
    server = await startServer();
  });
  afterEach(async () => {
    await server?.stop();
  });

  const pinRows = async (c: Client, chatId: string) => (await c.messages(chatId)).filter((m) => m.kind === 'pin');

  it('direct chat: B pins A\'s message and A unpins; both see the rows in order, nobody gets unread/preview, not deletable or reactable', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await waitFor('verified', () => a.chat(chatId).members.some((m) => m.trust === 'verified'));
    await sleep(500);
    const storedOnA: { seq: number; kind: string; sender: string }[] = [];
    a.engine.events.on('stored', (batch) => {
      for (const m of batch.messages) storedOnA.push({ seq: m.seq, kind: m.kind, sender: m.senderUserId });
    });

    const target = await a.engine.sendText(chatId, 'pin me');
    await waitFor('B has it with a seq', async () => (await b.messages(chatId)).find((m) => m.clientMsgId === target)?.seq != null, 30_000);
    await waitFor('A has it with a seq', async () => (await a.messages(chatId)).find((m) => m.clientMsgId === target)?.seq != null);
    const seq = (await a.messages(chatId)).find((m) => m.clientMsgId === target)!.seq!;
    const baseA = { ...a.chat(chatId) };
    const baseB = { ...b.chat(chatId) };

    const aId = a.engine.me.userId;
    const p1 = { v: 1, t: 'pin', id: target, from: aId, seq, on: true, at: Date.now() } as const;
    const p2 = { ...p1, on: false, at: p1.at + 1 } as const;
    const id1 = await b.engine.enqueueBody(chatId, { ...p1 });
    const id2 = await b.engine.enqueueBody(chatId, { ...p2 });
    await waitFor('A has both pin rows', async () => (await pinRows(a, chatId)).length === 2 && (await pinRows(a, chatId)).every((m) => m.seq != null), 30_000);
    await waitFor('B has both pin rows acked', async () => (await pinRows(b, chatId)).length === 2 && (await pinRows(b, chatId)).every((m) => m.seq != null));

    const rowsA = await pinRows(a, chatId);
    expect(rowsA.map((m) => m.clientMsgId)).toEqual([id1, id2]);
    expect(rowsA.map((m) => m.body)).toEqual([p1, p2]);
    expect(rowsA.every((m) => m.senderUserId === b.engine.me.userId && !m.outgoing && m.state === 'ok')).toBe(true);
    const pinStored = storedOnA.filter((x) => x.kind === 'pin');
    expect(pinStored.map((x) => x.seq)).toEqual(rowsA.map((m) => m.seq));
    expect(pinStored.every((x) => x.sender === b.engine.me.userId)).toBe(true);

    // weight 0 on both sides
    expect(a.chat(chatId).unread).toBe(baseA.unread);
    expect(a.chat(chatId).lastMessage).toMatchObject({ kind: 'text', outgoing: true });
    expect(b.chat(chatId).unread).toBe(baseB.unread);
    expect(b.chat(chatId).lastMessage?.kind).toBe('text');

    expect(await a.engine.deleteMessagesForEveryone(chatId, [id1])).toMatchObject([{ outcome: 'not-deletable' }]);
    expect(await a.engine.setReaction(chatId, id1, '\u{1F44D}')).toBe('not-reactable');

    // a malformed pin arrives as unknown
    const bad = await b.engine.enqueueBody(chatId, { ...p1, seq: 0, at: p1.at + 2 } as never);
    await waitFor('A has the malformed row', async () => (await a.messages(chatId)).find((m) => m.clientMsgId === bad)?.seq != null, 30_000);
    expect((await a.messages(chatId)).find((m) => m.clientMsgId === bad)!.kind).toBe('unknown');
    for (const c of [a, b]) await c.engine.stop();
  });

  it('group of three: C pins B\'s message; A and B receive a weight-0 pin row; any member may send it', async () => {
    const a = await makeClient(server, { name: 'GA' });
    const b = await makeClient(server, { name: 'GB' });
    const c = await makeClient(server, { name: 'GC' });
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

    const target = await b.engine.sendText(chatId, 'group pin');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has it with a seq`, async () => (await cl.messages(chatId)).find((m) => m.clientMsgId === target)?.seq != null, 30_000);
    const seq = (await c.messages(chatId)).find((m) => m.clientMsgId === target)!.seq!;
    const base = { a: { ...a.chat(chatId) }, b: { ...b.chat(chatId) } };

    const id = await c.engine.enqueueBody(chatId, { v: 1, t: 'pin', id: target, from: b.engine.me.userId, seq, on: true, at: Date.now() });
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has the pin row with a seq`, async () => (await pinRows(cl, chatId)).find((m) => m.clientMsgId === id)?.seq != null, 30_000);
    for (const cl of [a, b]) {
      const row = (await pinRows(cl, chatId))[0]!;
      expect(row).toMatchObject({ senderUserId: c.engine.me.userId, outgoing: false, state: 'ok', body: { t: 'pin', id: target, from: b.engine.me.userId, seq, on: true } });
    }
    expect(a.chat(chatId).unread).toBe(base.a.unread);
    expect(b.chat(chatId).unread).toBe(base.b.unread);
    expect(a.chat(chatId).lastMessage?.kind).toBe(base.a.lastMessage?.kind);
    expect((await pinRows(c, chatId))[0]).toMatchObject({ outgoing: true });
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
