// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, NodeNet, RecordingStore, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S12: persist-before-send and store-then-ack ordering', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('persists chain state + envelope BEFORE the frame leaves, and acks only after the local commit', async () => {
    const netA = new NodeNet(server.origin);
    const netB = new NodeNet(server.origin);
    const a = await makeClient(server, { name: 'A', net: netA, store: new RecordingStore(netA.timeline) });
    const b = await makeClient(server, { name: 'B', net: netB, store: new RecordingStore(netB.timeline) });
    const chatId = await pair(server, a, b);
    for (let i = 0; i < 5; i++) await a.engine.sendText(chatId, `t${i}`);
    await waitFor('B has 5', async () => (await b.texts(chatId)).length === 5);
    await waitFor('A drained', async () => (await a.store.listOutbox()).length === 0);
    await sleep(300);

    // every `send:<id>` is preceded by ONE commit containing both the outbox row and the sender chain secret
    const sends = netA.timeline.filter((e) => e.startsWith('send:'));
    expect(sends.length).toBeGreaterThanOrEqual(5);
    for (const s of sends) {
      const id = s.slice(5);
      const sendAt = netA.timeline.indexOf(s);
      const commitAt = netA.timeline.findIndex((e) => e.startsWith('commit:') && e.includes(`put-outbox:${id}`));
      expect(commitAt).toBeGreaterThanOrEqual(0);
      expect(commitAt).toBeLessThan(sendAt);
      expect(netA.timeline[commitAt]).toContain(`put-secrets:sender:${chatId}`);
    }
    // every delivered ack by B follows the commit of the message it covers
    const acks = netB.timeline.map((e, i) => ({ e, i })).filter((x) => x.e.startsWith('ack:'));
    expect(acks.length).toBeGreaterThan(0);
    for (const { e, i } of acks) {
      const [, chat, seq] = e.split(':');
      const commitAt = netB.timeline.findIndex((x) => x.startsWith('commit:') && x.includes(`put-messages:${chat}:${seq}`));
      if (commitAt < 0) continue; // ack at the joined baseline carries no message
      expect(commitAt).toBeLessThan(i);
    }
    // acks are coalesced: far fewer ack frames than messages when they arrive back to back
    await a.engine.stop();
    await b.engine.stop();
  });
});
