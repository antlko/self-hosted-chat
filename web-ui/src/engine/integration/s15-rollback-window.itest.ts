// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../store/memory';
import { MemoryHighWater } from '../highwater';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S15: rollback window (no (skId,n) reuse after a restore)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  const pairs = (chatId: string, dev: string) => server.sql(`select substr(encode(envelope,'hex'),5,16) from messages where chat_id='${chatId}' and sender_device_id='${dev}'`).split('\n');

  it('offline send right after a restore: the high-water mark (kept outside the store) forces a rotation BEFORE sealing', async () => {
    const hw = new MemoryHighWater(); // stands in for localStorage: survives a restore of the IndexedDB content
    const a = await makeClient(server, { name: 'A', engine: { highWater: hw } });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    await a.engine.sendText(chatId, 'pre');
    await waitFor('B pre', async () => (await b.texts(chatId)).length === 1);
    const backup = (a.store as MemoryStore).snapshot();
    for (const t of ['m1', 'm2', 'm3']) await a.engine.sendText(chatId, t);
    await waitFor('B m3', async () => (await b.texts(chatId)).length === 4);
    await a.engine.stop();

    const r = await makeClient(server, { name: 'A-restored', store: MemoryStore.fromSnapshot(backup), net: a.net, engine: { highWater: hw } });
    const old = (await r.engine.internals.ctx.keys.loadSender(chatId))!.chain;
    const oldSk = old.skId;
    expect(old.n).toBeLessThan(hw.get(`${chatId}:${oldSk}`)!); // the restored chain is behind the mark
    // NOT started: offline. A naive engine would seal with a counter the server already saw.
    await r.engine.sendText(chatId, 'offline-after-restore');
    expect(r.events.filter((e) => e.type === 'rotation').map((e) => (e.payload as { reason: string }).reason)).toEqual(['rollback']);
    expect(r.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId).not.toBe(oldSk);
    await r.engine.start();
    await waitFor('B reads it', async () => (await b.texts(chatId)).includes('offline-after-restore'));
    const rows = pairs(chatId, r.engine.me.deviceId);
    expect(new Set(rows).size).toBe(rows.length); // no (skId, n) pair used twice
    await r.engine.stop();
    await b.engine.stop();
  });
});
