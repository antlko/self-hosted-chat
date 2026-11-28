// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toHex } from '../../crypto';
import { type ServerHandle, makeClient, ownStatuses, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S3: sender offline queues 5 messages, restarts, reconnects with lost acks', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('no duplicates, order preserved, same clientMsgIds, identical bytes, no re-encryption across restart', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await a.engine.sendText(chatId, 'warmup');
    await waitFor('B got warmup', async () => (await b.texts(chatId)).length === 1);
    await waitFor('warmup delivered', async () => (await ownStatuses(a, chatId)).join() === 'delivered');

    a.net.goOffline();
    await waitFor('A offline', () => a.engine.connectionState !== 'connected');
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push(await a.engine.sendText(chatId, `q${i}`));
    expect((await ownStatuses(a, chatId)).slice(1)).toEqual(Array(5).fill('pending'));

    const outbox = await a.store.listOutbox();
    expect(outbox.map((o) => o.clientMsgId)).toEqual(ids);
    const sealed = outbox.map((o) => toHex(o.envelope));
    const nBefore = a.engine.internals.ctx.keys.senders.get(chatId)!.chain.n;

    // Engine restart mid-way: a new instance is built from the persisted store only.
    await a.engine.stop();
    let dropSent = true;
    const a2 = await makeClient(server, {
      name: 'A2',
      store: a.store,
      net: a.net,
      engine: { testHooks: { dropIncoming: (f) => dropSent && f.t === 'sent' } },
    });
    expect((await a2.store.listOutbox()).map((o) => o.clientMsgId)).toEqual(ids);
    expect((await ownStatuses(a2, chatId)).slice(1)).toEqual(Array(5).fill('pending'));
    await a2.engine.start();
    // lazily loaded chain state is identical: nothing was re-sealed
    expect((await a2.engine.internals.ctx.keys.loadSender(chatId))!.chain.n).toBe(nBefore);

    // Back online; the server stores all 5 but every `sent` ack is lost on the way back.
    a2.net.goOnline();
    a2.env.fireOnline();
    await waitFor('B got all', async () => (await b.texts(chatId)).length === 6);
    expect(await b.texts(chatId)).toEqual(['warmup', 'q1', 'q2', 'q3', 'q4', 'q5']);
    expect(await ownStatuses(a2, chatId)).toEqual(['delivered', ...Array(5).fill('pending')]); // acks lost: still clocks
    expect(server.sql(`select count(*) from messages where chat_id='${chatId}' and sender_device_id='${a2.engine.me.deviceId}'`)).toBe('7');

    // Reconnect with acks flowing: the same 5 frames (identical bytes, same ids) are resent; server answers idempotently.
    dropSent = false;
    a2.net.dropSockets();
    await waitFor('outbox drained', async () => (await a2.store.listOutbox()).length === 0);
    expect(server.sql(`select count(*) from messages where chat_id='${chatId}' and sender_device_id='${a2.engine.me.deviceId}'`)).toBe('7'); // no duplicates (profile + warmup + 5)
    const rows = server.sql(`select client_msg_id::text || ' ' || encode(envelope,'hex') from messages where chat_id='${chatId}' and sender_device_id='${a2.engine.me.deviceId}' order by seq`).split('\n');
    expect(rows.slice(2).map((r) => r.split(' ')[0])).toEqual(ids);
    expect(rows.slice(2).map((r) => r.split(' ')[1])).toEqual(sealed); // byte-identical to what was persisted before the restart
    await waitFor('ticks', async () => (await ownStatuses(a2, chatId)).join() === Array(6).fill('delivered').join());
    expect(await a2.texts(chatId)).toEqual(['warmup', 'q1', 'q2', 'q3', 'q4', 'q5']);
    expect(await b.texts(chatId)).toEqual(['warmup', 'q1', 'q2', 'q3', 'q4', 'q5']); // still no duplicates on B
    const seqs = (await a2.messages(chatId)).filter((m) => m.kind === 'text').map((m) => m.seq!);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(new Set(seqs).size).toBe(6);
    await sleep(200);
    await a2.engine.stop();
    await b.engine.stop();
  });
});
