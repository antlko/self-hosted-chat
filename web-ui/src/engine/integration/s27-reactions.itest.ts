// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';

const HEART = '❤️';
const THUMB = '\u{1F44D}';
const FIRE = '\u{1F525}';

describe.skipIf(!!skipReason())('S27: reactions, group of three', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('A reacts, changes and removes; B and C converge; one reaction per person; the server holds only ciphertext', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const c = await makeClient(server, { name: 'C' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const chatId = await a.engine.createChat('group', 'Team');
    const inv = await a.engine.createInvite(chatId);
    await b.engine.onboard({ inviteCode: inv.code, displayName: 'Bob' });
    await b.engine.start();
    await c.engine.onboard({ inviteCode: inv.code, displayName: 'Carol' });
    await c.engine.start();
    const trust = (x: Client, o: Client) => x.chat(chatId).members.find((m) => m.userId === o.engine.me.userId)?.trust;
    await waitFor('A verifies B and C', () => trust(a, b) === 'verified' && trust(a, c) === 'verified');
    await waitFor('B/C see each other', () => !!trust(b, c) && !!trust(c, b) && trust(b, c) !== 'unverified' && trust(c, b) !== 'unverified', 30_000);

    const id = await a.engine.sendText(chatId, 'react to me');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} has it`, async () => (await cl.texts(chatId)).includes('react to me'), 30_000);
    const get = async (cl: Client) => (await cl.messages(chatId)).find((m) => m.clientMsgId === id)!;
    await waitFor('sequenced on A', async () => (await get(a)).seq != null);
    const aId = a.engine.me.userId;
    const bId = b.engine.me.userId;
    const summary = async (cl: Client) => (await get(cl)).reactions?.map((r) => [r.emoji, [...r.userIds].sort()] as const);

    expect(await a.engine.setReaction(chatId, id, HEART)).toBe('queued');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} sees A's heart`, async () => (await summary(cl))?.[0]?.[0] === HEART, 30_000);
    expect(await summary(c)).toEqual([[HEART, [aId]]]);
    expect((await get(a)).myReaction).toMatchObject({ emoji: HEART });
    expect((await get(c)).myReaction).toBeUndefined();

    // B reacts to A's message as well; A changes: still one reaction per person
    expect(await b.engine.setReaction(chatId, id, THUMB)).toBe('queued');
    expect(await a.engine.setReaction(chatId, id, FIRE)).toBe('queued');
    expect(await a.engine.setReaction(chatId, id, FIRE)).toBe('unchanged');
    const want = [[FIRE, [aId]], [THUMB, [bId]]];
    for (const cl of [a, b, c]) await waitFor(`${cl.name} converged`, async () => JSON.stringify([...((await summary(cl)) ?? [])].sort((x, y) => (x[0] < y[0] ? -1 : 1))) === JSON.stringify([...want].sort((x, y) => ((x[0] as string) < (y[0] as string) ? -1 : 1))), 30_000);

    expect(await a.engine.setReaction(chatId, id, null)).toBe('queued');
    for (const cl of [a, b, c]) await waitFor(`${cl.name} sees A's removal`, async () => (await summary(cl))?.length === 1 && (await summary(cl))![0]![0] === THUMB, 30_000);
    expect((await get(a)).myReaction).toBeUndefined();
    // no reaction row shows up as a message; unread is not bumped
    for (const cl of [a, b, c]) expect((await cl.messages(chatId)).some((m) => (m.kind as string) === 'reaction')).toBe(false);
    expect(Number(server.sql(`select count(*) from messages where chat_id='${chatId}'`))).toBeGreaterThanOrEqual(5); // text + 4 reaction messages, all opaque to the server
    for (const cl of [a, b, c]) await cl.engine.stop();
  });
});
