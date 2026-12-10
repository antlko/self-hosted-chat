// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S28: shared wallpaper body, direct chat', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('A sends wallpaper bodies; B receives them through `stored` in order; each counts as a new message in the chat list; the sender is the envelope sender', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await waitFor('verified', () => a.chat(chatId).members.some((m) => m.trust === 'verified'));
    await sleep(500);

    const storedOnB: { seq: number; kind: string; sender: string }[] = [];
    b.engine.events.on('stored', (batch) => {
      for (const m of batch.messages) storedOnB.push({ seq: m.seq, kind: m.kind, sender: m.senderUserId });
    });

    await a.engine.sendText(chatId, 'hello before');
    await waitFor('B has the text', async () => (await b.texts(chatId)).includes('hello before'));
    const base = { ...b.chat(chatId) };
    expect(base.unread).toBe(1);

    const w1 = { v: 1, t: 'wallpaper', kind: 'preset', id: 'aurora', blur: 12, dim: 35, pattern: true, at: Date.now() } as const;
    const w2 = { v: 1, t: 'wallpaper', kind: 'none', id: '', blur: 0, dim: 0, pattern: false, at: Date.now() + 1 } as const;
    const id1 = await a.engine.enqueueBody(chatId, { ...w1 });
    const id2 = await a.engine.enqueueBody(chatId, { ...w2 });
    expect(id1).not.toBe(id2);

    const wall = async (c: typeof a) => (await c.messages(chatId)).filter((m) => m.kind === 'wallpaper');
    await waitFor('B has both rows with a seq', async () => (await wall(b)).length === 2 && (await wall(b)).every((m) => m.seq != null), 30_000);
    await waitFor('A has both rows acked', async () => (await wall(a)).length === 2 && (await wall(a)).every((m) => m.seq != null));

    const rowsB = await wall(b);
    expect(rowsB.map((m) => m.clientMsgId)).toEqual([id1, id2]); // history order
    expect(rowsB[0]!.seq! < rowsB[1]!.seq!).toBe(true);
    expect(rowsB.map((m) => m.body)).toEqual([w1, w2]);
    expect(rowsB.every((m) => m.senderUserId === a.engine.me.userId && !m.outgoing && m.state === 'ok')).toBe(true);
    expect((await wall(a)).every((m) => m.outgoing && m.senderUserId === a.engine.me.userId)).toBe(true);

    // `stored` carried both, ascending, attributed to A
    const wallStored = storedOnB.filter((x) => x.kind === 'wallpaper');
    expect(wallStored.map((x) => x.seq)).toEqual(rowsB.map((m) => m.seq));
    expect(wallStored.every((x) => x.sender === a.engine.me.userId)).toBe(true);

    // like a new message: B gets two more unread and the preview; A's own changes are the preview but never unread
    const after = b.chat(chatId);
    expect(after.unread).toBe(base.unread + 2);
    expect(after.lastMessage?.kind).toBe('wallpaper');
    expect(after.lastActivityTs).toBeGreaterThanOrEqual(base.lastActivityTs);
    expect(a.chat(chatId).lastMessage).toMatchObject({ kind: 'wallpaper', outgoing: true });
    expect(a.chat(chatId).unread).toBe(0);

    // not deletable, not reactable
    expect(await b.engine.deleteMessagesForEveryone(chatId, [id1])).toMatchObject([{ outcome: 'not-deletable' }]);
    expect(await b.engine.setReaction(chatId, id1, '\u{1F44D}')).toBe('not-reactable');

    for (const c of [a, b]) await c.engine.stop();
  });
});
