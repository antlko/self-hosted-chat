// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { put } from '../../store/types';
import { TestTimers } from '../test-timers.test-util';
import { type Client, type ServerHandle, makeClient, skipReason, startServer, waitFor } from './harness';

/** A syntactically valid JPEG shell (SOI, APP0, payload, EOI): the engine validates the wire format, not the pixels. */
const jpeg = (tag: string): string => btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, ...[...tag].map((c) => c.charCodeAt(0)), 0xff, 0xd9));

describe.skipIf(!!skipReason())('S24: lazy profile photo (A has 15 chats, the two peers share one chat each, both outside the top 10)', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('the photo reaches a peer only when A writes there (or at the trickle tick); the server only ever sees ciphertext', async () => {
    const timers = new TestTimers();
    const a = await makeClient(server, { name: 'A', engine: { timers, now: timers.now } });
    const b1 = await makeClient(server, { name: 'B1' });
    const b2 = await makeClient(server, { name: 'B2' });
    await a.engine.onboard({ setupToken: server.setupToken, displayName: 'Alice' });
    await a.engine.start();
    const joinChat = async (b: Client, name: string): Promise<string> => {
      const chatId = await a.engine.createChat('direct');
      const inv = await a.engine.createInvite(chatId);
      await b.engine.onboard({ inviteCode: inv.code, displayName: name });
      await b.engine.start();
      return chatId;
    };
    const c1 = await joinChat(b1, 'Bob1');
    const c2 = await joinChat(b2, 'Bob2');
    const fillers: string[] = [];
    for (let i = 0; i < 13; i++) fillers.push(await a.engine.createChat('group', 'F' + i));
    // the peers' chats are the least active: outside the eager top 10
    const ctx = a.engine.internals.ctx;
    for (const [i, id] of [c1, c2, ...fillers].entries()) {
      const next = { ...ctx.chats.get(id)!, lastActivityTs: 1000 + i * 10 - (i < 2 ? 5000 : 0) };
      await ctx.apply([put('chats', next)]);
      ctx.chats.set(id, next);
    }
    await waitFor('all online', () => [a, b1, b2].every((c) => c.engine.connectionState === 'connected'));
    await waitFor('A verified both', () => a.chat(c1).members.some((m) => m.trust === 'verified') && a.chat(c2).members.some((m) => m.trust === 'verified'));
    const peerOf = (c: Client, chatId: string) => c.chat(chatId).members.find((m) => !m.self)!;

    const PHOTO = jpeg('SECRET-LAZY-AVATAR-' + 'q'.repeat(40));
    await a.engine.setProfile({ name: 'Alice Lee', avatar: PHOTO });
    // light send: the name arrives everywhere, the photo nowhere (both chats are outside the top 10)
    await waitFor('B1 sees the new name', () => peerOf(b1, c1).name === 'Alice Lee');
    await waitFor('B2 sees the new name', () => peerOf(b2, c2).name === 'Alice Lee');
    expect(peerOf(b1, c1).avatar).toBeUndefined();
    expect(peerOf(b2, c2).avatar).toBeUndefined();

    // A writes in B1's chat: the profile goes first, B1 gets the photo; B2 still has none
    await a.engine.sendText(c1, 'hello bob');
    await waitFor('B1 got the photo', () => peerOf(b1, c1).avatar === PHOTO);
    await waitFor('B1 got the text', async () => (await b1.texts(c1)).includes('hello bob'));
    expect(peerOf(b2, c2).avatar).toBeUndefined();

    // the trickle tick delivers it to B2 without anybody writing there
    await timers.advance(3000);
    await waitFor('B2 got the photo', () => peerOf(b2, c2).avatar === PHOTO);
    expect(b2.chat(c2).avatar).toBe(PHOTO);

    // blind server: ciphertext only
    for (const id of [c1, c2]) {
      expect(Number(server.sql(`select count(*) from messages where chat_id='${id}'`))).toBeGreaterThanOrEqual(2);
      expect(Number(server.sql(`select count(*) from messages where chat_id='${id}' and position('SECRET-LAZY-AVATAR'::bytea in envelope) > 0`))).toBe(0);
      expect(Number(server.sql(`select count(*) from messages where chat_id='${id}' and position('avatar'::bytea in envelope) > 0`))).toBe(0);
    }
    for (const c of [a, b1, b2]) await c.engine.stop();
  });
});
