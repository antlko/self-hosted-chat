// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateIdentity, toHex } from '../../crypto';
import { type ServerHandle, makeClient, pair, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S8: contact identity key change blocks sending until accepted', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('detects the swapped key, blocks (incl. queued items), unblocks on accept', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chatId = await pair(server, a, b);
    const bId = b.engine.me.userId;
    await waitFor('A verified B', () => a.chat(chatId).members.find((m) => m.userId === bId)?.trust === 'verified');
    await a.engine.sendText(chatId, 'hello');
    await waitFor('B got hello', async () => (await b.texts(chatId)).length === 1);
    const before = await a.engine.getSafetyNumber(bId);
    expect(before.forPendingKey).toBe(false);

    // A message queued while offline BEFORE the key change must not leave once the change is known.
    a.net.goOffline();
    await waitFor('A offline', () => a.engine.connectionState !== 'connected');
    await a.engine.sendText(chatId, 'queued-before-change');
    // The server (or its operator) now announces a different identity key for B's device.
    const fresh = await generateIdentity(true);
    server.sql(`update devices set identity_pub = decode('${toHex(fresh.publicRaw)}','hex') where id='${b.engine.me.deviceId}'`);
    const sendsBefore = a.net.outbound.filter((f) => f.t === 'send').length;
    a.net.goOnline();
    a.env.fireOnline();

    await waitFor('key change detected', () => a.chat(chatId).blockedBy.length === 1);
    expect(a.chat(chatId).blockedBy).toEqual([bId]);
    expect(a.events.filter((e) => e.type === 'keyChange').map((e) => e.payload)).toEqual([{ userId: bId, chatIds: [chatId] }]);
    expect(a.chat(chatId).members.find((m) => m.userId === bId)).toMatchObject({ keyChanged: true, trust: 'verified' });

    // Blocking: new sends are refused with a typed error, the queued one stays in the outbox, no `send` frame leaves.
    const err = await a.engine.sendText(chatId, 'must-not-send').catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'KEY_CHANGE_BLOCKED', data: { userIds: [bId] } });
    await sleep(600);
    expect(a.net.outbound.filter((f) => f.t === 'send').length).toBe(sendsBefore);
    expect((await a.engine.internals.ctx.store.listOutbox()).map((o) => (o.body as { text: string }).text)).toEqual(['queued-before-change']);
    expect(await b.texts(chatId)).toEqual(['hello']);

    // The safety number for the announced key differs from the verified one, and is flagged as such.
    const pending = await a.engine.getSafetyNumber(bId);
    expect(pending.forPendingKey).toBe(true);
    expect(pending.digits).not.toBe(before.digits);

    // B (real key) keeps talking; A cannot attribute it to the announced key: stored as pending-decrypt (counted as stored).
    await b.engine.sendText(chatId, 'from-real-b');
    await waitFor('A stored B message as pending', async () => (await a.messages(chatId)).some((m) => m.state === 'pending-decrypt'));
    const bLast = Number(server.sql(`select last_seq from chats where id='${chatId}'`));
    await waitFor('A acked it', () => server.sql(`select delivered_seq from chat_members where chat_id='${chatId}' and user_id='${a.engine.me.userId}'`) === String(bLast));

    // Accept: pinned key replaced, trust drops to 'unverified' (must be re-verified), sending resumes.
    await a.engine.acceptKeyChange(bId);
    expect(a.chat(chatId).blockedBy).toEqual([]);
    expect(a.chat(chatId).members.find((m) => m.userId === bId)).toMatchObject({ keyChanged: false, trust: 'unverified' });
    await waitFor('queued message sent', async () => (await a.store.listOutbox()).length === 0);
    expect(server.sql(`select count(*) from messages where chat_id='${chatId}' and sender_device_id='${a.engine.me.deviceId}'`)).toBe('3'); // profile, hello, queued
    await a.engine.sendText(chatId, 'after-accept');
    await waitFor('after-accept sent', async () => (await a.messages(chatId)).some((m) => m.outgoing && m.seq !== null && (m.body as { text?: string }).text === 'after-accept'));
    // The announced key is not B's real key: B's message can no longer be attributed (signature fails against the new pin).
    await waitFor('B message failed verification', async () => (await a.messages(chatId)).some((m) => m.state === 'failed' && m.reason === 'AUTH_FAILED'));
    expect((await a.engine.getSafetyNumber(bId)).digits).toBe(pending.digits);
    await a.engine.stop();
    await b.engine.stop();
  });
});
