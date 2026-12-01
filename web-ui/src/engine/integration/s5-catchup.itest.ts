// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, ownStatuses, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S5: B offline while A sends 1200 messages (catch-up pagination, rotation at 1000)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('pages of <=500, ordered, acked, with a sender-key rotation in the middle', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await sleep(500);
    b.net.goOffline();
    await waitFor('B offline', () => b.engine.connectionState !== 'connected');

    const N = 1200;
    const expected: string[] = [];
    for (let i = 1; i <= N; i++) {
      expected.push(`msg-${i}`);
      await a.engine.sendText(chatId, `msg-${i}`);
    }
    await waitFor('A: all acked by server', async () => (await a.store.listOutbox()).length === 0, 150_000, 200);
    expect(server.sql(`select count(*) from messages where chat_id='${chatId}' and sender_device_id='${a.engine.me.deviceId}'`)).toBe(String(N + 1)); // + profile
    expect(a.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'periodic-count')).toBe(true);

    const skdBefore = b.net.inbound.filter((f) => f.t === 'dm').length;
    b.net.goOnline();
    b.env.fireOnline();
    await waitFor('B received all', async () => (await b.engine.loadLatest(chatId, 1)).messages.at(-1)?.body !== undefined && (await b.texts(chatId)).length === N, 90_000, 200);

    // The chat order is the order the server stored the frames in. A frame the server refuses (`rate_limited` when the machine is slow and
    // frames arrive in a burst) is retried later and lands after frames that were already in flight, so the SEND order is not a guarantee.
    // What must hold: nothing lost, nothing duplicated, and the receiver pages exactly the sequence the server stored (= what the sender sees).
    const pageAll = async (cl: typeof a): Promise<string[]> => {
      const stepsNewestFirst: string[][] = [];
      let page = await cl.engine.loadLatest(chatId, 200);
      for (;;) {
        stepsNewestFirst.push(page.messages.filter((m) => m.kind === 'text').map((m) => (m.body as { text: string }).text));
        if (!page.hasMore) break;
        page = await cl.engine.loadBefore(chatId, page.messages[0]!.seq!, 200);
      }
      return stepsNewestFirst.reverse().flat();
    };
    const sentOrder = await pageAll(a);
    expect([...sentOrder].sort()).toEqual([...expected].sort()); // every message exactly once on the sender's side
    const all = await pageAll(b);
    expect(all).toEqual(sentOrder); // pagination API: contiguous, in the server's order, nothing duplicated

    // paging: first page came with hello, the rest was pulled with sync_more; the server sent <= 500 per page
    const pages = b.net.inbound.filter((f) => f.t === 'msgs');
    expect(pages.length).toBeGreaterThanOrEqual(3);
    expect(Math.max(...pages.map((p) => (p.items as unknown[]).length))).toBeLessThanOrEqual(500);
    expect(b.net.outbound.filter((f) => f.t === 'sync_more').length).toBeGreaterThanOrEqual(2);
    // decrypt/commit batches are <= 100 messages
    const stored = b.events.filter((e) => e.type === 'stored').map((e) => (e.payload as { messages: unknown[] }).messages.length);
    expect(Math.max(...stored)).toBeLessThanOrEqual(100);
    // the rotation SKD arrived before the messages of the new chain: two receiver chains, nothing left pending
    expect(b.net.inbound.filter((f) => f.t === 'dm').length).toBeGreaterThan(skdBefore);
    expect((await b.store.listSecretKeys(`recv:${chatId}:${a.engine.me.deviceId}:`)).length).toBe(2);
    expect(await b.store.listPending(chatId)).toEqual([]);
    expect(b.chat(chatId).unread).toBe(N);
    expect(b.engine.internals.ctx.chats.get(chatId)!.cursor).toBe(Number(server.sql(`select last_seq from chats where id='${chatId}'`)));

    await waitFor('A: all delivered', async () => (await ownStatuses(a, chatId)).every((s) => s === 'delivered'), 30_000, 200);
    expect(server.sql(`select delivered_seq = (select last_seq from chats where id='${chatId}') from chat_members where chat_id='${chatId}' and user_id='${b.engine.me.userId}'`)).toBe('t');
    await a.engine.stop();
    await b.engine.stop();
  });
});
