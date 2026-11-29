// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { b64, newUuid } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function setup(kind: 'group' | 'direct' = 'group') {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const mk = (): Promise<Engine> => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  let e = await mk();
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat(kind, kind === 'group' ? 'G' : undefined);
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  await a.installChain();
  const errors: { code: string; message: string }[] = [];
  e.events.on('error', (p) => errors.push(p));
  const ctx = () => e.internals.ctx;
  return {
    be,
    store,
    chatId,
    a,
    errors,
    get e() {
      return e;
    },
    get ctx() {
      return ctx();
    },
    feed: (...items: Awaited<ReturnType<typeof a.seal>>[]) => ctx().msgs.ingest(chatId, items),
    restart: async () => {
      await e.stop();
      e = await mk();
      await e.start();
      await until('online again', () => e.connectionState === 'connected');
      return e;
    },
  };
}

const photo = (mediaId: string) => ({ v: 1 as const, t: 'photo' as const, mediaId, key: 'k'.repeat(43), noncePrefix: 'n'.repeat(11), ctSha256: 'h'.repeat(43), mime: 'image/jpeg', size: 3, w: 1, h: 1 });

describe('archive', () => {
  it('archive / unarchive persist across an engine restart; unknown chats are rejected; closed chats are never flagged', async () => {
    const s = await setup();
    expect(s.e.getChat(s.chatId)!.archived).toBe(false);
    await s.e.archiveChat(s.chatId);
    expect(s.e.getChat(s.chatId)!.archived).toBe(true);
    expect(s.e.listChats().find((c) => c.chatId === s.chatId)!.archived).toBe(true);
    const e2 = await s.restart();
    expect(e2.getChat(s.chatId)!.archived).toBe(true);
    await e2.unarchiveChat(s.chatId);
    const e3 = await s.restart();
    expect(e3.getChat(s.chatId)!.archived).toBe(false);
    await expect(e3.archiveChat(newUuid())).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // closed chats: archive is a no-op, the summary is never flagged (the UI lists them under Archive by state)
    await e3.archiveChat(s.chatId);
    await e3.leaveChat(s.chatId);
    const c = e3.getChat(s.chatId)!;
    expect(c.state).toBe('left');
    expect(c.archived).toBe(false);
    await e3.archiveChat(s.chatId);
    expect(e3.getChat(s.chatId)!.archived).toBe(false);
    await e3.stop();
  });

  it('a new incoming message brings an archived chat back; an own message does not', async () => {
    const s = await setup();
    await s.e.archiveChat(s.chatId);
    await s.e.sendText(s.chatId, 'mine');
    await until('own message sent', async () => (await s.e.loadLatest(s.chatId, 10)).messages.some((m) => m.outgoing && m.seq !== null));
    expect(s.e.getChat(s.chatId)!.archived).toBe(true);
    await s.feed(await s.a.seal('hello', 5));
    await until('unarchived', () => !s.e.getChat(s.chatId)!.archived);
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    // persisted
    const e2 = await s.restart();
    expect(e2.getChat(s.chatId)!.archived).toBe(false);
    // non-content system rows (profile) do not count as "a new message"
    await e2.archiveChat(s.chatId);
    await s.feed(await s.a.seal({ v: 1, t: 'profile', name: 'Ann' }, 6));
    expect(e2.getChat(s.chatId)!.archived).toBe(true); // profile rows are not messages: nothing was scheduled
    await e2.stop();
  });
});

describe('deleteChat: erase', () => {
  /** A chat with every kind of local data the erase list names. */
  async function fill(s: Awaited<ReturnType<typeof setup>>) {
    const { ctx, chatId } = s;
    const mediaId = newUuid();
    await s.feed(await s.a.seal('first', 1), await s.a.seal(photo(mediaId), 2));
    const m3 = await s.a.seal('to be deleted', 3);
    await s.feed(m3, await s.a.seal({ v: 1, t: 'delete', ids: [m3.clientMsgId] }, 4)); // a tombstone
    const stranger = await addPeer(s.e, chatId); // no chain installed: pending-decrypt row
    await s.feed(await stranger.seal('cannot read yet', 5));
    s.be.holdAcks = true;
    await s.e.sendText(chatId, 'queued'); // stays in the outbox
    await s.e.setDraft(chatId, 'half a thought');
    await s.e.createInvite(chatId); // `invite:` (join proof secret) + `link:` records
    await ctx.apply([put('meta', { key: `delintents:${chatId}`, value: [{ id: newUuid(), userId: s.a.userId, device: s.a.deviceId, ts: 1 }] }), put('meta', { key: `idxrm:${chatId}`, value: [3, 4] })]);
    const early = ctx.chatsvc as unknown as { earlyVouches: Map<string, unknown>; saveEarly(): Promise<void> };
    early.earlyVouches.set(`${chatId}:${newUuid()}:${s.a.userId}`, { fp: 'ff', by: s.a.userId });
    await early.saveEarly();
    return { mediaId, stranger };
  }
  const residue = async (s: Awaited<ReturnType<typeof setup>>, chatId: string) => {
    const st = s.store;
    const secrets = [...(await st.listSecretKeys('sender:')), ...(await st.listSecretKeys('recv:')), ...(await st.listSecretKeys('link:')), ...(await st.listSecretKeys('invite:'))].filter((k) => k.includes(chatId) || k.startsWith('link:') || k.startsWith('invite:'));
    return {
      chat: (await st.listChats()).filter((c) => c.chatId === chatId).length,
      messages: (await st.queryMessages(chatId, { limit: 1000, order: 'asc' })).length,
      pending: (await st.listPending(chatId)).length,
      members: (await st.listMembers(chatId)).length,
      outbox: (await st.listOutbox()).filter((o) => o.chatId === chatId).length,
      draft: await st.getDraft(chatId),
      intents: await st.getMeta(`delintents:${chatId}`),
      idxrm: await st.getMeta(`idxrm:${chatId}`),
      secrets,
      early: ((await s.ctx.store.getSetting<[string, unknown][]>('earlyVouches')) ?? []).filter(([k]) => k.startsWith(chatId)).length,
    };
  };

  it('erases the chat record, messages (tombstones too), pending rows, outbox, drafts, early vouches, invite links, intents, index log and sender keys', async () => {
    const s = await setup();
    const { mediaId } = await fill(s);
    const before = await residue(s, s.chatId);
    expect(before).toMatchObject({ chat: 1, members: 3, outbox: 1 });
    expect(before.messages).toBeGreaterThanOrEqual(5);
    expect(before.pending).toBe(1);
    expect(before.draft).toBeDefined();
    expect(before.intents).toBeDefined();
    expect(before.idxrm).toBeDefined();
    expect(before.early).toBe(1);
    expect(before.secrets.length).toBeGreaterThanOrEqual(3); // sender chain, receiver chain, invite secret + link
    await s.e.leaveChat(s.chatId);
    const events: { chatId: string; mediaIds: string[] }[] = [];
    s.e.events.on('chatDeleted', (p) => events.push(p));
    const changed: string[][] = [];
    s.e.events.on('chats', (p) => changed.push(p.chatIds));
    expect(await s.e.deleteChat(s.chatId)).toBe('deleted');
    expect(await residue(s, s.chatId)).toEqual({ chat: 0, messages: 0, pending: 0, members: 0, outbox: 0, draft: undefined, intents: undefined, idxrm: undefined, secrets: [], early: 0 });
    expect(s.e.getChat(s.chatId)).toBeUndefined();
    expect(s.e.listChats()).toEqual([]);
    expect(s.ctx.keys.senders.has(s.chatId)).toBe(false);
    expect(s.ctx.outbox.size).toBe(0);
    expect(events).toEqual([{ chatId: s.chatId, mediaIds: [mediaId] }]); // media cache + search purge hooks
    expect(changed.flat()).toContain(s.chatId);
    expect(s.e.pendingChatPurges().map((p) => p.chatId)).toEqual([s.chatId]);
    expect(await s.store.getSetting('deletedChats')).toBeDefined();
    await s.e.ackChatPurge(s.chatId);
    expect(s.e.pendingChatPurges()).toEqual([]);
    expect(await s.e.deleteChat(s.chatId)).toBe('not-found'); // idempotent
    await s.e.stop();
  });

  it('keeps everything that belongs to another chat, including a contact shared with the deleted chat', async () => {
    const s = await setup();
    const other = await s.e.createChat('group', 'Other');
    const c = await addPeer(s.e, other);
    await c.installChain();
    // the very same person (contact + member row) is also in the other chat
    const shared = s.ctx.members.get(s.chatId)!.get(s.a.userId)!;
    const sharedRow = { ...shared, chatId: other };
    await s.ctx.apply([put('members', sharedRow)]);
    s.ctx.members.get(other)!.set(s.a.userId, sharedRow);
    await s.feed(await s.a.seal('in the doomed chat', 1));
    await s.ctx.msgs.ingest(other, [await c.seal('keep me', 1)]);
    await s.e.setDraft(other, 'my draft');
    await s.e.leaveChat(s.chatId);
    expect(await s.e.deleteChat(s.chatId)).toBe('deleted');
    expect(s.e.getChat(other)).toBeDefined();
    expect((await s.e.loadLatest(other, 10)).messages.map((m) => (m.body as { text: string }).text)).toEqual(['keep me']);
    expect(s.e.getChat(other)!.draft).toBe('my draft');
    expect(s.ctx.contacts.get(s.a.userId)).toMatchObject({ trust: 'verified' }); // shared contact survives
    expect((await s.store.listContacts()).map((x) => x.userId)).toEqual(expect.arrayContaining([s.a.userId, c.userId]));
    expect((await s.store.listMembers(other)).map((m) => m.userId)).toContain(s.a.userId);
    expect(await s.store.listSecretKeys(`recv:${other}:`)).toHaveLength(1);
    // the other chat still decrypts new messages
    await s.ctx.msgs.ingest(other, [await c.seal('and still works', 2)]);
    expect((await s.e.loadLatest(other, 10)).messages.map((m) => m.state)).toEqual(['ok', 'ok']);
    // and can still send
    await s.e.sendText(other, 'sendable');
    expect((await s.e.loadLatest(other, 10)).messages.some((m) => m.outgoing)).toBe(true);
    await s.e.stop();
  });

  it('an ACTIVE chat is left on the server first; offline or a server error erases nothing; success erases', async () => {
    const s = await setup();
    await fill(s);
    s.be.holdAcks = false;
    s.be.down = true;
    expect(await s.e.deleteChat(s.chatId)).toBe('offline');
    s.be.down = false;
    expect(s.e.getChat(s.chatId)!.state).toBe('active');
    expect((await residue(s, s.chatId)).chat).toBe(1);
    expect((await residue(s, s.chatId)).messages).toBeGreaterThan(0);
    expect(await s.store.getSetting('deletedChats')).toBeUndefined();
    s.be.leaveStatus = 500;
    expect(await s.e.deleteChat(s.chatId)).toBe('failed');
    expect(s.e.getChat(s.chatId)!.state).toBe('active');
    expect((await residue(s, s.chatId)).messages).toBeGreaterThan(0);
    expect(s.be.leaveCalls).toBe(1);
    s.be.leaveStatus = 204;
    expect(await s.e.deleteChat(s.chatId)).toBe('deleted');
    expect(s.be.leaveCalls).toBe(2);
    expect(s.e.getChat(s.chatId)).toBeUndefined();
    expect((await residue(s, s.chatId)).messages).toBe(0);
    await s.e.stop();
  });
});

let barrierId = 1000;
/** Frames are handled strictly in order: once this dm (for the tombstoned chat) is acked, every frame injected before it has been processed. */
async function barrier(s: Awaited<ReturnType<typeof setup>>): Promise<void> {
  const id = ++barrierId;
  const from = s.be.frames.length;
  s.be.inject({ t: 'dm', id, from: s.a.deviceId, chatId: s.chatId, payload: 'AAAA' });
  await until('barrier acked', () => s.be.frames.slice(from).some((f) => f.t === 'dm_ack' && (f as { ids: number[] }).ids.includes(id)));
}

describe('deleteChat: the chat does not come back', () => {
  const chatState = (s: Awaited<ReturnType<typeof setup>>, chatId: string) => ({
    t: 'chat_state' as const,
    chatId,
    kind: 'group' as const,
    lastSeq: 9,
    joinedSeq: 0,
    members: [{ userId: s.be.userId, deviceId: s.be.deviceId, identityPub: b64(new Uint8Array(32)), role: 'admin' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }],
  });

  it('chat_state, msgs, msg, member, removed and dm frames for a deleted chat id change nothing, raise no error, and dms are acked', async () => {
    const s = await setup();
    await s.feed(await s.a.seal('hello', 1));
    await s.e.leaveChat(s.chatId);
    expect(await s.e.deleteChat(s.chatId)).toBe('deleted');
    const frames = s.be.frames.length;
    const late = await s.a.seal('late', 7);
    s.be.inject(chatState(s, s.chatId));
    s.be.inject({ t: 'msgs', chatId: s.chatId, items: [late], hasMore: false });
    s.be.inject({ t: 'msg', chatId: s.chatId, seq: late.seq, from: late.from, clientMsgId: late.clientMsgId, envelope: late.envelope, ts: late.ts });
    s.be.inject({ t: 'member', chatId: s.chatId, op: 'join', userId: newUuid() });
    s.be.inject({ t: 'removed', chatId: s.chatId });
    s.be.inject({ t: 'dm', id: 77, from: s.a.deviceId, chatId: s.chatId, payload: 'AAAA' });
    await until('dm acked (frames were processed in order)', () => s.be.frames.slice(frames).some((f) => f.t === 'dm_ack' && (f as { ids: number[] }).ids.includes(77)));
    await barrier(s);
    expect(s.e.listChats()).toEqual([]);
    expect(await s.store.listChats()).toEqual([]);
    expect(await s.store.queryMessages(s.chatId, { limit: 10, order: 'asc' })).toEqual([]);
    expect(s.be.frames.slice(frames).filter((f) => f.t === 'ack' || f.t === 'sync_more' || f.t === 'read')).toEqual([]); // nothing is asked or acknowledged for it
    expect(s.errors).toEqual([]);
    // a reconnect (hello) changes nothing either
    s.be.dropAll();
    await until('reconnected', () => s.be.frames.slice(frames).some((f) => f.t === 'hello'));
    s.be.inject(chatState(s, s.chatId));
    await barrier(s);
    expect(s.e.listChats()).toEqual([]);
    expect(s.errors).toEqual([]);
    await s.e.stop();
  });

  it('survives a restart; the hello cursors never mention it; an explicit rejoin (fresh invite) lifts the marker', async () => {
    const s = await setup();
    await s.e.leaveChat(s.chatId);
    await s.e.deleteChat(s.chatId);
    const e2 = await s.restart();
    s.be.inject(chatState(s, s.chatId));
    await barrier(s);
    expect(e2.listChats()).toEqual([]);
    const hello = s.be.frames.filter((f) => f.t === 'hello').pop() as { cursors?: unknown[] };
    expect(JSON.stringify(hello)).not.toContain(s.chatId);
    await s.ctx.archive.allowRejoin(s.chatId);
    await s.ctx.chatsvc.applyChatState(chatState(s, s.chatId));
    expect(e2.getChat(s.chatId)).toMatchObject({ state: 'active' });
    expect(e2.getChat(s.chatId)!.archived).toBe(false);
    await e2.stop();
  });

  it('a deletion interrupted by a crash (marker written, records still there) is finished at the next start', async () => {
    const s = await setup();
    await s.feed(await s.a.seal('hello', 1));
    await s.e.leaveChat(s.chatId);
    const early = s.ctx.chatsvc as unknown as { earlyVouches: Map<string, unknown>; saveEarly(): Promise<void> };
    early.earlyVouches.set(`${s.chatId}:${newUuid()}:${s.a.userId}`, { fp: 'ff', by: s.a.userId }); // left over from before the "crash"
    await early.saveEarly();
    await s.e.stop();
    await s.store.apply([put('settings', { key: 'x', value: 1 })]); // raw store write: unrelated record, must stay
    // the marker is written through the sealed layer, as the engine does
    const tmp = await Engine.create({ store: s.store, baseUrl: 'http://fake', origin: 'http://fake', fetch: s.be.fetch, webSocket: s.be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true });
    await tmp.internals.ctx.apply([put('settings', { key: 'deletedChats', value: [{ chatId: s.chatId, at: Date.now() }] })]);
    await tmp.stop();
    expect((await s.store.listChats()).length).toBe(1);
    const e2 = await s.restart();
    expect(await s.store.listChats()).toEqual([]);
    expect(await s.store.queryMessages(s.chatId, { limit: 10, order: 'asc' })).toEqual([]);
    expect(e2.listChats()).toEqual([]);
    expect(((await e2.internals.ctx.store.getSetting<[string, unknown][]>('earlyVouches')) ?? []).filter(([k]) => k.startsWith(s.chatId))).toEqual([]);
    await e2.stop();
  });

  it('markers older than the 30-day server retention are dropped', async () => {
    const s = await setup();
    await s.e.stop();
    const old = newUuid();
    const tmp = await Engine.create({ store: s.store, baseUrl: 'http://fake', origin: 'http://fake', fetch: s.be.fetch, webSocket: s.be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true });
    await tmp.internals.ctx.apply([put('settings', { key: 'deletedChats', value: [{ chatId: old, at: Date.now() - 31 * 24 * 3600 * 1000 }, { chatId: s.chatId, at: Date.now() - 1000 }] })]);
    await tmp.stop();
    const e2 = await s.restart();
    expect(e2.internals.ctx.archive.isDeleted(old)).toBe(false);
    expect(e2.internals.ctx.archive.isDeleted(s.chatId)).toBe(true);
    await e2.stop();
  });

});
