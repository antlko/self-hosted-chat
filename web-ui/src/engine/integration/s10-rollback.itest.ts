// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../store/memory';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S10: sender state restored from an old backup', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('detects the rollback from its own messages on the server and rotates the sender key', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await a.engine.sendText(chatId, 'pre');
    await waitFor('B pre', async () => (await b.texts(chatId)).length === 1);

    const backup = (a.store as MemoryStore).snapshot(); // "backup" taken here
    const oldChain = a.engine.internals.ctx.keys.senders.get(chatId)!.chain;
    const oldSkId = oldChain.skId;
    const nAtBackup = oldChain.n;
    for (const t of ['m1', 'm2', 'm3']) await a.engine.sendText(chatId, t);
    await waitFor('B m3', async () => (await b.texts(chatId)).length === 4);
    await a.engine.stop();

    // Restore: a new engine from the OLD store content (same account/cookie). Its chain counter is behind what the server has seen.
    const restored = await makeClient(server, { name: 'A-restored', store: MemoryStore.fromSnapshot(backup), net: a.net });
    const restoredChain = (await restored.engine.internals.ctx.keys.loadSender(chatId))!.chain;
    expect(restoredChain.skId).toBe(oldSkId);
    expect(restoredChain.n).toBe(nAtBackup); // behind: the server already has counters >= this value
    await restored.engine.start();
    await waitFor('rotation after rollback', () => restored.events.some((e) => e.type === 'rotation'));
    expect(restored.events.filter((e) => e.type === 'rotation').map((e) => (e.payload as { reason: string }).reason)).toEqual(['rollback']);
    const st = restored.engine.internals.ctx.keys.senders.get(chatId)!;
    expect(st.chain.skId).not.toBe(oldSkId);
    expect(st.chain.n).toBe(0);
    // Lost own messages are visible as placeholders (content cannot be recovered from the server: it is E2EE and we kept no copy).
    await waitFor('placeholders', async () => (await restored.messages(chatId)).filter((m) => m.reason === 'OWN_UNKNOWN').length === 3);

    await restored.engine.sendText(chatId, 'post-restore');
    await waitFor('B reads post-restore', async () => (await b.texts(chatId)).includes('post-restore'));
    expect((await b.texts(chatId)).slice(-1)).toEqual(['post-restore']);

    // No (skId, counter) pair was ever used twice by A's device: the key/nonce of the rolled-back counters is not reused.
    const rows = server.sql(`select substr(encode(envelope,'hex'),5,16) from messages where chat_id='${chatId}' and sender_device_id='${restored.engine.me.deviceId}'`).split('\n');
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(new Set(rows).size).toBe(rows.length);
    const last = Number(server.sql(`select last_seq from chats where id='${chatId}'`));
    expect(restored.engine.internals.ctx.chats.get(chatId)!.cursor).toBe(last);
    await restored.engine.stop();
    await b.engine.stop();
  });
});
