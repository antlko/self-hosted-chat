// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fromHex } from '../../crypto';
import { type Client, type ServerHandle, makeClient, skipReason, sleep, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S7: group of 3, removal + rotation, late joiner', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  const trustOf = (c: Client, chatId: string, other: Client) => c.chat(chatId).members.find((m) => m.userId === other.engine.me.userId)?.trust;
  const envelopeOf = (chatId: string, seq: number) => fromHex(server.sql(`select encode(envelope,'hex') from messages where chat_id='${chatId}' and seq=${seq}`));

  it('removed member is cut off cryptographically, remaining members keep talking, late joiner has no history', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    expect(a.chat(chatId).waitingForJoin).toBe(true);
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await waitFor('A sees B', () => trustOf(a, chatId, b) === 'verified');
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();

    // Trust model: inviter verified the joiner by proof; B trusts C through A's signed vouch; C learns B through the inviter's `others` vouch.
    await waitFor('A verifies C', () => trustOf(a, chatId, c) === 'verified');
    await waitFor('B vouched for C', () => trustOf(b, chatId, c) === 'vouched');
    expect(trustOf(b, chatId, a)).toBe('verified');
    expect(trustOf(c, chatId, a)).toBe('verified');
    await waitFor('C vouched for B by the verified inviter', () => trustOf(c, chatId, b) === 'vouched'); // group members are never trusted on first use
    // names + group name reach joiners through encrypted messages only
    await waitFor('titles', () => c.chat(chatId).name === 'Team' && c.chat(chatId).members.some((m) => m.name === 'Alice'));

    // Everyone can talk to everyone.
    await a.engine.sendText(chatId, 'a1');
    await b.engine.sendText(chatId, 'b1');
    await c.engine.sendText(chatId, 'c1');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} sees 3`, async () => (await cl.texts(chatId)).length === 3, 30_000);
    for (const cl of [a, b, c]) expect((await cl.texts(chatId)).sort()).toEqual(['a1', 'b1', 'c1']);
    const skBefore = a.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId;
    const bSkBefore = b.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId;

    // ---- removal ----
    await expect(b.engine.removeMember(chatId, c.engine.me.userId)).rejects.toMatchObject({ code: 'NOT_ADMIN' });
    await a.engine.removeMember(chatId, c.engine.me.userId);
    await waitFor('C notified', () => c.chat(chatId).state === 'removed');
    expect(c.events.some((e) => e.type === 'removed' && (e.payload as { chatId: string }).chatId === chatId)).toBe(true);
    expect(server.sql(`select left_at is not null from chat_members where chat_id='${chatId}' and user_id='${c.engine.me.userId}'`)).toBe('t');
    // mandatory rotation on both remaining members
    await waitFor('A rotated', () => a.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId !== skBefore);
    await waitFor('B rotated', () => b.engine.internals.ctx.keys.senders.get(chatId)!.chain.skId !== bSkBefore);
    expect(a.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'removal')).toBe(true);
    expect(b.events.some((e) => e.type === 'rotation' && (e.payload as { reason: string }).reason === 'removal')).toBe(true);
    expect(a.chat(chatId).members.find((m) => m.userId === c.engine.me.userId)!.left).toBe(true);
    await expect(c.engine.sendText(chatId, 'ghost')).rejects.toMatchObject({ code: 'CHAT_CLOSED' });

    await a.engine.sendText(chatId, 'after-removal-a');
    await b.engine.sendText(chatId, 'after-removal-b');
    for (const cl of [a, b]) await waitFor(`${cl.name} sees post-removal`, async () => (await cl.texts(chatId)).length === 5, 30_000);
    await sleep(500);
    // C received nothing after removal ...
    expect(await c.texts(chatId)).not.toContain('after-removal-a');
    expect((await c.texts(chatId)).length).toBe(3);
    // ... and could not decrypt it even if the server handed the ciphertext over: it never got the new sender keys.
    const rows = server.sql(`select seq || ' ' || sender_device_id::text || ' ' || client_msg_id::text from messages where chat_id='${chatId}' order by seq desc limit 2`).split('\n');
    for (const row of rows) {
      const [seq, dev, cm] = row.split(' ') as [string, string, string];
      const ik = c.engine.internals.ctx.contacts.get([...c.engine.internals.ctx.members.get(chatId)!.values()].find((m) => m.deviceId === dev)!.userId)!.identityPub;
      const r = await c.engine.internals.ctx.keys.tryOpenWithHeldKeys(chatId, dev, envelopeOf(chatId, Number(seq)), ik, cm);
      expect(r).toBe('NO_CHAIN'); // new skId: C holds only the pre-removal chains
      expect(r).not.toBe('opened');
    }
    expect((await c.store.listSecretKeys(`recv:${chatId}:${a.engine.me.deviceId}:`)).length).toBe(1);
    expect((await a.store.listSecretKeys(`recv:${chatId}:${b.engine.me.deviceId}:`)).length).toBe(2);

    // ---- late joiner ----
    const preD = await a.engine.sendText(chatId, 'before-D');
    await waitFor('B sees before-D', async () => (await b.texts(chatId)).includes('before-D'));
    const preSeq = (await a.messages(chatId)).find((m) => m.clientMsgId === preD)!.seq!;
    const d = await makeClient(server, { name: 'D' });
    const inv2 = await a.engine.createInvite(chatId);
    await d.engine.onboard({ inviteCode: inv2.code, displayName: 'Dave' });
    await d.engine.start();
    await waitFor('A verifies D', () => trustOf(a, chatId, d) === 'verified');
    await waitFor('B vouched for D', () => trustOf(b, chatId, d) === 'vouched');
    await a.engine.sendText(chatId, 'for-D');
    await b.engine.sendText(chatId, 'from-B-after-D');
    await waitFor('D reads new messages', async () => {
      const t = await d.texts(chatId);
      return t.includes('for-D') && t.includes('from-B-after-D');
    }, 30_000);
    const dTexts = await d.texts(chatId);
    for (const old of ['a1', 'b1', 'c1', 'after-removal-a', 'after-removal-b', 'before-D']) expect(dTexts).not.toContain(old);
    const dRows = await d.messages(chatId);
    expect(Math.min(...dRows.filter((m) => m.seq !== null).map((m) => m.seq!))).toBeGreaterThan(preSeq);
    // cryptographic: the pre-join ciphertext (same chain, earlier counter) is useless to D
    const aDev = a.engine.me.deviceId;
    const ikA = d.engine.internals.ctx.contacts.get(a.engine.me.userId)!.identityPub;
    expect(await d.engine.internals.ctx.keys.tryOpenWithHeldKeys(chatId, aDev, envelopeOf(chatId, preSeq), ikA, preD)).toBe('REPLAY');
    for (const cl of [a, b, d]) await cl.engine.stop();
    await c.engine.stop();
  });
});
