// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, sleep, startServer, skipReason, waitFor } from './harness';

describe.skipIf(!!skipReason())('S22a: reply fields end to end', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('reply: B quotes A; both resolve the original in this chat only; old-format and hostile-format texts still show; the server only sees ciphertext', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await waitFor('verified', () => a.chat(chatId).members.some((m) => m.trust === 'verified'));
    await sleep(500);

    const orig = await a.engine.sendText(chatId, 'what time is dinner?');
    await waitFor('B has it with a seq', async () => (await b.messages(chatId)).find((m) => m.clientMsgId === orig)?.seq != null);
    const origB = (await b.messages(chatId)).find((m) => m.clientMsgId === orig)!;

    const answer = await b.engine.sendText(chatId, 'seven SECRET-REPLY-TEXT', { reply: { id: orig, from: a.engine.me.userId, seq: origB.seq! } });
    await waitFor('A has the reply', async () => (await a.messages(chatId)).some((m) => m.clientMsgId === answer));
    const got = (await a.messages(chatId)).find((m) => m.clientMsgId === answer)!;
    expect(got.body).toEqual({ v: 1, t: 'text', text: 'seven SECRET-REPLY-TEXT', reply: { id: orig, from: a.engine.me.userId, seq: origB.seq } });
    expect(got.senderUserId).toBe(b.engine.me.userId);
    // resolve-only: the original is looked up locally, same chat, same sender
    const resolved = await a.engine.findMessage(chatId, (got.body as { reply: { id: string } }).reply.id);
    expect(resolved).toMatchObject({ clientMsgId: orig, senderUserId: a.engine.me.userId });

    // an old-format message (no extra fields) and a message with garbage extras both render as plain text
    const old = await a.engine.enqueueBody(chatId, { v: 1, t: 'text', text: 'old client message' });
    const hostile = await a.engine.enqueueBody(chatId, { v: 1, t: 'text', text: 'hostile extras', reply: 7, fwd: { name: 5 } } as never);
    await waitFor('B has both', async () => {
      const t = await b.texts(chatId);
      return t.includes('old client message') && t.includes('hostile extras');
    });
    const bodies = new Map((await b.messages(chatId)).map((m) => [m.clientMsgId, m.body]));
    expect(bodies.get(old)).toEqual({ v: 1, t: 'text', text: 'old client message' });
    expect(bodies.get(hostile)).toEqual({ v: 1, t: 'text', text: 'hostile extras' });

    // the original is deleted for everyone: the quote then resolves to a tombstone for both
    await waitFor('orig sequenced on A', async () => (await a.messages(chatId)).find((m) => m.clientMsgId === orig)?.seq != null);
    await a.engine.deleteMessagesForEveryone(chatId, [orig]);
    await waitFor('B tombstone', async () => (await b.engine.findMessage(chatId, orig))?.deleted === true);
    expect(await b.engine.findMessage(chatId, orig)).toMatchObject({ deleted: true, body: null, senderUserId: a.engine.me.userId });

    // blind server: neither the reply text nor the field names reach it in the clear
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}'`))).toBeGreaterThanOrEqual(4);
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and position('SECRET-REPLY-TEXT'::bytea in envelope) > 0`))).toBe(0);
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}' and position('reply'::bytea in envelope) > 0`))).toBe(0);
    for (const c of [a, b]) await c.engine.stop();
  });

});

describe.skipIf(!!skipReason())('S22b: forward fields end to end', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('forward: the copy in a second chat carries only the original sender name; the true sender is the forwarder', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const ab = await pair(server, a, b);
    const second = await a.engine.createChat('direct');
    const inv = await a.engine.createInvite(second);
    expect(await b.engine.joinWithInvite(inv.code)).toBe(second);
    await waitFor('second chat is up on both', () => b.chat(second)?.state === 'active' && a.chat(second)?.members.some((m) => !m.self && m.trust !== undefined));
    await sleep(500);

    await a.engine.sendText(ab, 'forward me');
    await waitFor('B has it', async () => (await b.texts(ab)).includes('forward me'));
    // B forwards it into the second chat under A's display name
    await b.engine.sendText(second, 'forward me', { fwd: { name: 'Alice' } });
    const copy = await waitFor('A has the forward', async () => (await a.messages(second)).find((x) => (x.body as { fwd?: unknown } | null)?.fwd !== undefined));
    expect(copy.body).toEqual({ v: 1, t: 'text', text: 'forward me', fwd: { name: 'Alice' } });
    expect(copy.senderUserId).toBe(b.engine.me.userId); // the true sender is the forwarder; the name is only an assertion
    expect(JSON.stringify(copy.body)).not.toContain(a.engine.me.userId);
    // an unusable name is refused when sending instead of being dropped silently
    expect(() => b.engine.sendText(second, 'x', { fwd: { name: '\u0000\u0001' } })).toThrow();
    for (const x of [a, b]) await x.engine.stop();
  });
});
