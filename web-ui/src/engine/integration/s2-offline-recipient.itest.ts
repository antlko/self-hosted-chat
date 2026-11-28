// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, ownStatuses, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S2: A sends while B is offline; ticks pending -> sent -> delivered -> read', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('exact tick states and in-order delivery', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await waitFor('B verified peer', () => a.chat(chatId).members.some((m) => m.trust === 'verified'));
    // let the join handshake settle (profiles, SKDs) before B goes away
    await waitFor('handshake', async () => (await a.texts(chatId)).length === 0 && a.engine.getChat(chatId)!.lastMessage === null);
    await sleep(500);

    b.net.goOffline();
    await waitFor('B socket down', () => b.engine.connectionState !== 'connected');

    const texts = ['one', 'two', 'three'];
    for (const t of texts) await a.engine.sendText(chatId, t);

    // Right after sendText resolves the messages are sealed + persisted (clock) and the ack may already have arrived (one check);
    // nothing can be delivered or read: B is offline.
    expect((await ownStatuses(a, chatId)).every((s) => s === 'pending' || s === 'sent')).toBe(true);
    expect((await a.store.listOutbox()).length + (await a.messages(chatId)).filter((m) => m.seq !== null && m.kind === 'text').length).toBe(3);

    // Server acks: 1 check each; nobody has delivered.
    await waitFor('3 sent', async () => (await ownStatuses(a, chatId)).join() === 'sent,sent,sent');
    expect(await a.store.listOutbox()).toEqual([]);
    const seqs = (await a.messages(chatId)).filter((m) => m.kind === 'text').map((m) => m.seq!);
    expect(seqs.length).toBe(3);
    expect(seqs[1]! - seqs[0]!).toBe(1);
    expect(a.chat(chatId).lastMessage).toMatchObject({ kind: 'text', preview: 'three', outgoing: true, status: 'sent' });
    // Still sent (not delivered) a moment later: B is really offline.
    await sleep(400);
    expect(await ownStatuses(a, chatId)).toEqual(['sent', 'sent', 'sent']);

    // B comes back (online event => immediate reconnect, no backoff wait).
    b.net.goOnline();
    b.env.fireOnline();
    await waitFor('B received', async () => (await b.texts(chatId)).length === 3);
    expect(await b.texts(chatId)).toEqual(texts);
    expect(b.chat(chatId).unread).toBe(3);
    expect(b.chat(chatId).lastMessage).toMatchObject({ preview: 'three', outgoing: false });

    // Stored-then-acked: A sees 2 grey, not accent.
    await waitFor('delivered', async () => (await ownStatuses(a, chatId)).join() === 'delivered,delivered,delivered');
    expect(a.chat(chatId).lastMessage!.status).toBe('delivered');

    // Read: needs open chat + visible app + viewport report, debounced 300 ms.
    const last = seqs[2]!;
    b.engine.reportViewed(chatId, last); // chat not open yet: ignored
    await sleep(500);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered', 'delivered', 'delivered']);
    b.engine.setOpenChat(chatId);
    b.env.setVisible(false);
    b.engine.reportViewed(chatId, last); // app hidden: no read
    await sleep(500);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered', 'delivered', 'delivered']);
    expect(b.chat(chatId).unread).toBe(3);
    b.env.setVisible(true);
    b.engine.reportViewed(chatId, seqs[0]!);
    await sleep(100);
    b.engine.reportViewed(chatId, last); // debounce restarts
    await sleep(150);
    expect(await ownStatuses(a, chatId)).toEqual(['delivered', 'delivered', 'delivered']); // 250 ms since first report, < 300 after last
    await waitFor('read', async () => (await ownStatuses(a, chatId)).join() === 'read,read,read');
    expect(b.chat(chatId).unread).toBe(0);
    expect(server.sql(`select read_seq from chat_members where chat_id='${chatId}' order by read_seq desc limit 1`)).toBe(String(last));
    // Exactly one read frame was needed for the debounced reports.
    expect(b.net.outbound.filter((f) => f.t === 'read').length).toBe(1);

    await a.engine.stop();
    await b.engine.stop();
  });
});
