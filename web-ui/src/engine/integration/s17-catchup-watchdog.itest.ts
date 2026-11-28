// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S17: catch-up always makes progress (lost sync_more reply, slow consumer)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('a dropped page mid-catch-up is re-requested by the watchdog (no forced reconnect)', async () => {
    let msgsSeen = 0;
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, {
      name: 'B',
      engine: {
        syncWatchdogMs: 1500,
        testHooks: {
          dropIncoming: (f) => {
            if (f.t !== 'msgs') return false;
            msgsSeen++;
            return msgsSeen === 2; // the second page (first sync_more reply) is lost
          },
        },
      },
    });
    const chatId = await pair(server, a, b);
    await sleep(500);
    b.net.goOffline();
    await waitFor('B offline', () => b.engine.connectionState !== 'connected');
    const N = 620;
    for (let i = 1; i <= N; i++) await a.engine.sendText(chatId, `m${i}`);
    await waitFor('A drained', async () => (await a.store.listOutbox()).length === 0, 150_000, 200);

    // ---- one lost reply: watchdog re-requests, no reconnect needed ----
    msgsSeen = 0;
    const opened = b.net.wsOpened;
    b.net.goOnline();
    b.env.fireOnline();
    await waitFor('B caught up', async () => (await b.texts(chatId)).length === N, 60_000, 200);
    expect(msgsSeen).toBeGreaterThanOrEqual(3); // page 1, dropped page 2, re-requested page 2
    const pulls = b.net.outbound.filter((f) => f.t === 'sync_more' && String(f.ref).startsWith('sync:'));
    expect(pulls.length).toBeGreaterThanOrEqual(2);
    expect(pulls[0]!.afterSeq).toBe(pulls[1]!.afterSeq); // the same range was asked for again
    expect(b.net.wsOpened).toBe(opened + 1); // only the normal reconnect, none forced by the watchdog
    expect(b.events.some((e) => e.type === 'error' && (e.payload as { code: string }).code === 'SYNC_RETRY')).toBe(true);
    // every message exactly once, contiguous seqs (send order may differ slightly when the server rate-limits a pipelined frame)
    const got = await b.texts(chatId);
    expect([...got].sort()).toEqual(Array.from({ length: N }, (_, i) => `m${i + 1}`).sort());
    const seqs = (await b.messages(chatId)).filter((m) => m.kind === 'text').map((m) => m.seq!);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(seqs[seqs.length - 1]! - seqs[0]! + 1).toBe(seqs.length);
    await a.engine.stop();
    await b.engine.stop();
  });
});
