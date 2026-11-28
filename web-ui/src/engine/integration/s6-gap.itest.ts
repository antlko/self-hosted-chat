// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S6: dropped live frame triggers sync_more', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('gap detection pulls the missing message, deduplicates, keeps order', async () => {
    let dropNext = false;
    let droppedSeq = 0;
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, {
      name: 'B',
      engine: {
        testHooks: {
          dropIncoming: (f) => {
            if (dropNext && f.t === 'msg') {
              dropNext = false;
              droppedSeq = f.seq as number;
              return true;
            }
            return false;
          },
        },
      },
    });
    const chatId = await pair(server, a, b);
    await sleep(500);
    await a.engine.sendText(chatId, 'm1');
    await waitFor('B m1', async () => (await b.texts(chatId)).length === 1);
    const cursorAfterM1 = b.engine.internals.ctx.chats.get(chatId)!.cursor;
    const syncBefore = b.net.outbound.filter((f) => f.t === 'sync_more').length;

    dropNext = true;
    await a.engine.sendText(chatId, 'm2'); // frame lost on the way to B
    await waitFor('m2 dropped', () => droppedSeq > 0);
    await sleep(300);
    expect(await b.texts(chatId)).toEqual(['m1']); // B has no idea yet (no later frame to reveal the gap)
    expect(droppedSeq).toBe(cursorAfterM1 + 1);

    await a.engine.sendText(chatId, 'm3'); // seq = cursor + 2: the gap is visible
    await waitFor('B recovered m2 and m3', async () => (await b.texts(chatId)).length === 3);
    expect(await b.texts(chatId)).toEqual(['m1', 'm2', 'm3']);
    const syncs = b.net.outbound.filter((f) => f.t === 'sync_more').slice(syncBefore);
    expect(syncs.length).toBeGreaterThanOrEqual(1);
    expect(syncs[0]).toMatchObject({ chatId, afterSeq: cursorAfterM1 });
    // contiguous cursor reaches the server's last seq; delivered ack covers everything
    const last = Number(server.sql(`select last_seq from chats where id='${chatId}'`));
    expect(b.engine.internals.ctx.chats.get(chatId)!.cursor).toBe(last);
    await waitFor('A sees delivered', async () => (await a.messages(chatId)).filter((m) => m.outgoing && m.kind === 'text').every((m) => m.status === 'delivered'));
    // no duplicate rows from live + pulled copies
    const seqs = (await b.messages(chatId)).map((m) => m.seq!);
    expect(new Set(seqs).size).toBe(seqs.length);
    await a.engine.stop();
    await b.engine.stop();
  });
});
