// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../store/memory';
import { MemoryHighWater } from '../highwater';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S16: nothing is sealed until catch-up is complete', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('restore + lost high-water mark: a message sent while connected but behind is queued unsealed, then sealed after the rollback was detected', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await a.engine.sendText(chatId, 'pre');
    await waitFor('B pre', async () => (await b.texts(chatId)).length === 1);
    const backup = (a.store as MemoryStore).snapshot();
    for (const t of ['m1', 'm2', 'm3']) await a.engine.sendText(chatId, t);
    await waitFor('B m3', async () => (await b.texts(chatId)).length === 4);
    await a.engine.stop();

    let dropMsgs = true;
    const r = await makeClient(server, {
      name: 'A-restored',
      store: MemoryStore.fromSnapshot(backup),
      net: a.net,
      engine: { highWater: new MemoryHighWater(), testHooks: { dropIncoming: (f) => dropMsgs && f.t === 'msgs' } },
    });
    const ctx = r.engine.internals.ctx;
    const oldChain = (await ctx.keys.loadSender(chatId))!.chain;
    const [oldSk, oldN] = [oldChain.skId, oldChain.n];
    await r.engine.start();
    await waitFor('connected, chat_state says we are behind', () => r.engine.connectionState === 'connected' && ctx.chats.get(chatId)!.serverLastSeq > ctx.chats.get(chatId)!.cursor);
    await waitFor('hello burst done', () => (ctx.msgs as unknown as { helloDone: boolean }).helloDone);

    const sendsBefore = r.net.outbound.filter((f) => f.t === 'send').length; // the net (and its log) is shared with the old engine
    const id = await r.engine.sendText(chatId, 'while-behind');
    const item = ctx.outbox.get(id)!;
    expect(item.unsealed).toBe(true); // queued, NOT sealed
    expect(item.envelope.length).toBe(0);
    expect((await ctx.keys.loadSender(chatId))!.chain.n).toBe(oldN); // chain untouched
    expect(r.events.filter((e) => e.type === 'rotation').map((e) => JSON.stringify(e.payload))).toEqual([]);
    expect((await r.engine.loadLatest(chatId, 50)).messages.at(-1)).toMatchObject({ clientMsgId: id, status: 'pending', seq: null });
    expect(r.net.outbound.filter((f) => f.t === 'send').length).toBe(sendsBefore);

    // catch-up completes: our own messages on the server prove the chain was rolled back -> rotate, THEN seal and send
    dropMsgs = false;
    r.net.dropSockets();
    await waitFor('rollback rotation', () => r.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'rollback'));
    await waitFor('sealed and sent', async () => (await b.texts(chatId)).includes('while-behind'));
    const st = ctx.keys.senders.get(chatId)!;
    expect(st.chain.skId).not.toBe(oldSk);
    expect(ctx.outbox.size).toBe(0);
    const rows = server.sql(`select substr(encode(envelope,'hex'),5,16) from messages where chat_id='${chatId}' and sender_device_id='${r.engine.me.deviceId}'`).split('\n');
    expect(new Set(rows).size).toBe(rows.length); // no (skId, n) reuse
    await r.engine.stop();
    await b.engine.stop();
  });
});
