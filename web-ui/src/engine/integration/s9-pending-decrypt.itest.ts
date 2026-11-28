// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StoredBatch } from '../types';
import { type ServerHandle, makeClient, ownStatuses, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S9: messages that arrive before their SKD', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('stored as pending-decrypt, counted as delivered, retried when the SKD arrives', async () => {
    let dropDm = true;
    const stored: StoredBatch[] = [];
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, {
      name: 'B',
      engine: { testHooks: { dropIncoming: (f) => dropDm && f.t === 'dm' }, onMessagesStored: (batch) => stored.push(batch) },
    });
    const chatId = await pair(server, a, b);
    await a.engine.sendText(chatId, 'm1');
    await a.engine.sendText(chatId, 'm2');
    await waitFor('B stored them (undecrypted)', async () => (await b.messages(chatId)).filter((m) => m.state === 'pending-decrypt').length >= 2);
    await sleep(300);

    // B cannot read them yet: no body, state pending-decrypt, but they are stored and counted for the delivered ack.
    let rows = (await b.messages(chatId)).filter((m) => !m.outgoing);
    expect(rows.every((m) => m.state === 'pending-decrypt' && m.body === null)).toBe(true);
    expect(await b.texts(chatId)).toEqual([]);
    expect((await b.store.listPending(chatId)).length).toBe(rows.length);
    expect(stored.flatMap((s) => s.messages).filter((m) => !m.outgoing)).toEqual([]); // search hook only sees decrypted messages
    expect(b.chat(chatId).unread).toBe(rows.length);
    const last = Number(server.sql(`select last_seq from chats where id='${chatId}'`));
    expect(b.engine.internals.ctx.chats.get(chatId)!.cursor).toBe(last);
    await waitFor('A sees delivered for undecryptable-yet messages', async () => (await ownStatuses(a, chatId)).join() === 'delivered,delivered');
    expect(server.sql(`select count(*) from device_messages where recipient_device_id='${b.engine.me.deviceId}'`)).not.toBe('0'); // SKD still waiting on the server

    // The SKD arrives (re-sent by the server on reconnect): pending messages are decrypted in place.
    dropDm = false;
    b.net.dropSockets();
    await waitFor('B decrypted', async () => (await b.texts(chatId)).length === 2);
    expect(await b.texts(chatId)).toEqual(['m1', 'm2']);
    rows = (await b.messages(chatId)).filter((m) => !m.outgoing);
    expect(rows.every((m) => m.state === 'ok')).toBe(true);
    expect(await b.store.listPending(chatId)).toEqual([]);
    expect(b.chat(chatId).unread).toBe(2); // profile message is not an unread-worthy kind
    expect(stored.flatMap((s) => s.messages).filter((m) => !m.outgoing && m.kind === 'text').map((m) => (m.body as { text: string }).text)).toEqual(['m1', 'm2']);
    await waitFor('dm acked', () => server.sql(`select count(*) from device_messages where recipient_device_id='${b.engine.me.deviceId}'`) === '0');
    // The envelope bytes are not kept once decrypted.
    expect((await b.store.queryMessages(chatId, { limit: 50, order: 'asc' })).every((m) => m.envelope === undefined)).toBe(true);
    await a.engine.stop();
    await b.engine.stop();
  });
});
