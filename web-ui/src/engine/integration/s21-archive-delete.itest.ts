// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ServerHandle, makeClient, pair, skipReason, startServer, waitFor } from './harness';

describe.skipIf(!!skipReason())('S21: archive, delete chat, no resurrection', () => {
  let server: ServerHandle;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(async () => {
    await server?.stop();
  });

  it('A archives (an incoming message brings the chat back), leaves-and-deletes; B keeps writing; A reconnects and restarts: the chat stays gone, no errors, the other chat with B is intact', async () => {
    const a = await makeClient(server, { name: 'A' });
    const b = await makeClient(server, { name: 'B' });
    const chat1 = await pair(server, a, b);
    await waitFor('A trusts B', () => a.chat(chat1).members.some((m) => m.trust === 'verified'));
    // a second chat with the same person
    const chat2 = await a.engine.createChat('direct');
    const inv2 = await a.engine.createInvite(chat2);
    expect(await b.engine.joinWithInvite(inv2.code)).toBe(chat2);
    await waitFor('chat2 ready', () => a.engine.getChat(chat2)?.members.some((m) => !m.self && m.trust === 'verified') && b.engine.getChat(chat2)?.members.some((m) => !m.self));

    await b.engine.sendText(chat1, 'b1');
    await a.engine.sendText(chat1, 'a1');
    await b.engine.sendText(chat2, 'b2');
    await waitFor('texts in both chats', async () => (await a.texts(chat1)).length === 2 && (await a.texts(chat2)).length === 1 && (await b.texts(chat1)).length === 2);

    // archive: own sends do not unarchive, an incoming message does
    await a.engine.archiveChat(chat1);
    expect(a.chat(chat1).archived).toBe(true);
    await a.engine.sendText(chat1, 'a-own');
    await waitFor('own send stored', async () => (await a.texts(chat1)).includes('a-own'));
    expect(a.chat(chat1).archived).toBe(true);
    await b.engine.sendText(chat1, 'b-wakes-you');
    await waitFor('unarchived by the incoming message', () => !a.chat(chat1).archived);
    expect(a.chat(chat1).unread).toBeGreaterThan(0);

    // leave and delete
    const errorsBefore = a.events.filter((e) => e.type === 'error').length;
    expect(await a.engine.deleteChat(chat1)).toBe('deleted');
    expect(a.engine.getChat(chat1)).toBeUndefined();
    await waitFor('B sees A left', () => b.chat(chat1).members.some((m) => m.userId === a.engine.me.userId && m.left));
    await b.engine.sendText(chat1, 'after-1');
    await b.engine.sendText(chat1, 'after-2');

    // reconnect: hello, chat_states and syncs must not bring it back
    a.net.goOffline();
    await waitFor('A offline', () => a.engine.connectionState !== 'connected');
    await b.engine.sendText(chat1, 'while-A-offline');
    a.net.goOnline();
    a.env.fireOnline();
    await waitFor('A online', () => a.engine.connectionState === 'connected');
    // barrier: a message of the OTHER chat sent after everything above arrives through the same connection
    await b.engine.sendText(chat2, 'barrier');
    await waitFor('barrier arrived', async () => (await a.texts(chat2)).includes('barrier'));
    expect(a.engine.listChats().map((c) => c.chatId)).toEqual([chat2]);
    expect(a.engine.getChat(chat1)).toBeUndefined();
    expect(a.events.filter((e) => e.type === 'error').length).toBe(errorsBefore);
    expect((await a.store.listChats()).map((c) => c.chatId)).toEqual([chat2]);

    // the other chat with the same peer is intact: trust, history, keys (receive and send)
    expect(a.chat(chat2).members.find((m) => !m.self)!.trust).toBe('verified');
    expect(await a.texts(chat2)).toEqual(['b2', 'barrier']);
    await a.engine.sendText(chat2, 'a2');
    await waitFor('B reads a2', async () => (await b.texts(chat2)).includes('a2'));

    // restart from the persisted store only
    await a.engine.stop();
    const a2 = await makeClient(server, { name: 'A2', store: a.store, net: a.net });
    await a2.engine.start();
    await waitFor('A2 online', () => a2.engine.connectionState === 'connected');
    await b.engine.sendText(chat2, 'barrier-2');
    await waitFor('barrier-2 arrived', async () => (await a2.texts(chat2)).includes('barrier-2'));
    expect(a2.engine.listChats().map((c) => c.chatId)).toEqual([chat2]);
    expect(a2.events.filter((e) => e.type === 'error')).toEqual([]);
    expect(a2.engine.pendingChatPurges().map((p) => p.chatId)).toEqual([chat1]); // the search index was never opened: the purge is still owed
    for (const x of [a2, b]) await x.engine.stop();
  });

  it('a closed chat (left) is erased directly; offline erases nothing for an active chat', async () => {
    const srv = await startServer(); // the setup token registers one admin per server: this test needs its own
    try {
      const a1 = await makeClient(srv, { name: 'A1' });
      const b1 = await makeClient(srv, { name: 'B1' });
      const chatId = await pair(srv, a1, b1);
      await waitFor('trusted', () => a1.chat(chatId).members.some((m) => m.trust === 'verified'));
      await b1.engine.sendText(chatId, 'hello');
      await waitFor('hello arrived', async () => (await a1.texts(chatId)).includes('hello'));
      a1.net.goOffline();
      await waitFor('offline', () => a1.engine.connectionState !== 'connected');
      expect(await a1.engine.deleteChat(chatId)).toBe('offline');
      expect(a1.chat(chatId).state).toBe('active');
      expect(await a1.texts(chatId)).toEqual(['hello']);
      a1.net.goOnline();
      a1.env.fireOnline();
      await waitFor('online', () => a1.engine.connectionState === 'connected');
      await a1.engine.leaveChat(chatId);
      expect(a1.chat(chatId).state).toBe('left');
      expect(await a1.engine.deleteChat(chatId)).toBe('deleted');
      expect(a1.engine.listChats()).toEqual([]);
      for (const x of [a1, b1]) await x.engine.stop();
    } finally {
      await srv.stop();
    }
  });
});
