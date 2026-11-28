// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, ownStatuses, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S4: server killed (SIGKILL) and restarted mid-send', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('no loss, no duplication, order preserved', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await sleep(300);

    const sent: string[] = [];
    for (let i = 1; i <= 12; i++) {
      sent.push(`m${i}`);
      await a.engine.sendText(chatId, `m${i}`);
    }
    // kill as soon as some (not all) have been acknowledged: frames are in flight / unacked
    await waitFor('some acked', async () => (await ownStatuses(a, chatId)).filter((s) => s !== 'pending').length >= 3, 10_000, 2);
    await server.kill();
    for (let i = 13; i <= 24; i++) {
      sent.push(`m${i}`);
      await a.engine.sendText(chatId, `m${i}`); // queued while the server is down
    }
    await waitFor('clients notice', () => a.engine.connectionState !== 'connected' && b.engine.connectionState !== 'connected');
    expect((await ownStatuses(a, chatId)).filter((s) => s === 'pending').length).toBeGreaterThanOrEqual(12);
    await sleep(300);
    await server.start();
    a.env.fireOnline();
    b.env.fireOnline();

    await waitFor('B has everything', async () => (await b.texts(chatId)).length === 24, 40_000);
    expect(await b.texts(chatId)).toEqual(sent);
    await waitFor('A outbox empty', async () => (await a.store.listOutbox()).length === 0, 40_000);
    await waitFor('A ticks delivered', async () => (await ownStatuses(a, chatId)).every((s) => s === 'delivered'), 40_000);
    expect(await a.texts(chatId)).toEqual(sent);
    // server: exactly 24 text messages + 1 profile from A, 1 profile from B, contiguous seqs
    const n = server.sql(`select count(*) from messages where chat_id='${chatId}' and sender_device_id='${a.engine.me.deviceId}'`);
    expect(n).toBe('25');
    expect(server.sql(`select count(distinct client_msg_id) from messages where chat_id='${chatId}'`)).toBe(server.sql(`select count(*) from messages where chat_id='${chatId}'`));
    expect(server.sql(`select max(seq)-min(seq)+1 = count(*) from messages where chat_id='${chatId}'`)).toBe('t');
    // local stores have the same contiguous cursor as the server
    const last = server.sql(`select last_seq from chats where id='${chatId}'`);
    expect(String(a.engine.internals.ctx.chats.get(chatId)!.cursor)).toBe(last);
    expect(String(b.engine.internals.ctx.chats.get(chatId)!.cursor)).toBe(last);
    await a.engine.stop();
    await b.engine.stop();
  });
});
