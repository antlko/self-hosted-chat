// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { createSignedPrekey, fingerprint, generateIdentity } from '../crypto';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import type { EngineOptions } from './types';
import { b64, hex, newUuid, uuidToBytes } from './util';

vi.setConfig({ testTimeout: 30_000 }); // CPU-heavy tests run in parallel workers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function boot(opts: Partial<EngineOptions> = {}, store = new MemoryStore(), be = new FakeBackend()) {
  const mk = () => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, ...opts });
  const e = await mk();
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(20);
  const selfState = (members: object[], lastSeq: number, joinedSeq = 0) => ({
    t: 'chat_state' as const,
    chatId,
    kind: 'group' as const,
    lastSeq,
    joinedSeq,
    members: [{ userId: be.userId, deviceId: be.deviceId, identityPub: b64(e.internals.ctx.session.identityPub), role: 'admin' as const, joinedSeq, deliveredSeq: 0, readSeq: 0, left: false }, ...members] as never,
  });
  return { e, be, chatId, store, mk, selfState };
}

async function ghost(be: FakeBackend, invitedBy?: string) {
  const id = await generateIdentity(false);
  const deviceId = newUuid();
  const userId = newUuid();
  const spk = await createSignedPrekey(id, uuidToBytes(deviceId), 1, false);
  const bundle = { deviceId, userId, identityPub: b64(id.publicRaw), spk: { keyId: 1, pub: b64(spk.publicRaw), sig: b64(spk.signature) } };
  be.bundles.set(deviceId, bundle);
  return { userId, deviceId, bundle, fp: hex(await fingerprint(id.publicRaw)), id, member: { userId, deviceId, identityPub: b64(id.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false, ...(invitedBy ? { invitedBy } : {}) } };
}

describe('hostile server: sequence numbers', () => {
  it('receipts are clamped to the chat\'s last seq and garbage is ignored', async () => {
    const { e, be, chatId, selfState } = await boot();
    const g = await ghost(be);
    be.inject(selfState([g.member], 3, 0));
    await until('state applied', () => e.getChat(chatId)!.members.length === 2);
    be.inject({ t: 'receipt', chatId, userId: g.userId, deliveredSeq: 9_000_000, readSeq: 9_000_000 });
    await until('receipt applied', () => e.internals.ctx.members.get(chatId)!.get(g.userId)!.readSeq > 0);
    expect(e.internals.ctx.members.get(chatId)!.get(g.userId)).toMatchObject({ deliveredSeq: 3, readSeq: 3 });
    be.inject({ t: 'receipt', chatId, userId: g.userId, deliveredSeq: -5, readSeq: Number.NaN as never });
    be.inject({ t: 'receipt', chatId, userId: g.userId, deliveredSeq: 1.5 as never, readSeq: 1 });
    await sleep(40);
    expect(e.internals.ctx.members.get(chatId)!.get(g.userId)).toMatchObject({ deliveredSeq: 3, readSeq: 3 });
    // cursors in chat_state are clamped too
    be.inject(selfState([{ ...g.member, deliveredSeq: 99, readSeq: 99 }], 4, 0));
    await until('state 2', () => e.internals.ctx.chats.get(chatId)!.serverLastSeq === 4);
    expect(e.internals.ctx.members.get(chatId)!.get(g.userId)).toMatchObject({ deliveredSeq: 4, readSeq: 4 });
    await e.stop();
  });

  it('chat_state with joinedSeq > lastSeq is ignored', async () => {
    const errors: string[] = [];
    const { e, be, chatId, selfState } = await boot();
    e.events.on('error', (p) => errors.push(p.code));
    const before = { ...e.internals.ctx.chats.get(chatId)! };
    be.inject(selfState([], 5, 10));
    const g = await ghost(be);
    be.inject(selfState([{ ...g.member, joinedSeq: 99 }], 5, 0));
    await until('errors', () => errors.filter((c) => c === 'BAD_CHAT_STATE').length === 2);
    expect(e.internals.ctx.chats.get(chatId)).toEqual(before);
    expect(e.getChat(chatId)!.members.length).toBe(1);
    await e.stop();
  });

  it('a server that keeps answering hasMore without progress cannot loop the client', async () => {
    const errors: string[] = [];
    const { e, be, chatId } = await boot();
    e.events.on('error', (p) => errors.push(p.code));
    be.inject({ t: 'msgs', chatId, items: [], hasMore: true });
    await until('stall detected', () => errors.includes('SYNC_STALLED'));
    expect(e.getChat(chatId)!.syncStalled).toBe(true);
    await sleep(100);
    expect(be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length).toBe(0);
    await e.stop();
  });

  it('a page that repeats the same items with hasMore=true stops after the first non-progressing page', async () => {
    const errors: string[] = [];
    const { e, be, chatId } = await boot();
    e.events.on('error', (p) => errors.push(p.code));
    const peer = await addPeer(e, chatId);
    await peer.installChain();
    const item = await peer.seal('x', 1);
    be.inject({ t: 'msgs', chatId, items: [item], hasMore: true });
    await until('pulled', () => be.frames.some((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')));
    be.inject({ t: 'msgs', chatId, items: [item], hasMore: true }); // same page again: last seq (1) <= afterSeq (1)
    await until('stall', () => errors.includes('SYNC_STALLED'));
    expect(be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length).toBe(1);
    await e.stop();
  });
});

describe('hostile server: injected members', () => {
  it('a ghost group member is pending: no sender key goes to it until accepted; vouches only count from verified signers', async () => {
    const events: string[] = [];
    const { e, be, chatId, selfState } = await boot();
    e.events.on('newMemberPending', (p) => events.push(p.userId));
    const g = await ghost(be);
    be.inject(selfState([g.member], 0, 0));
    await until('pending', () => e.getChat(chatId)!.members.find((m) => m.userId === g.userId)?.newMemberPending);
    await until('event emitted', () => events.length === 1);
    expect(events).toEqual([g.userId]);
    await e.internals.ctx.keys.distribute(chatId);
    expect(be.frames.filter((f) => f.t === 'send_dm')).toEqual([]);

    // a vouch from a member who is not verified (here: another pending ghost) is ignored
    const g2 = await ghost(be, g.userId); // the server says g invited g2 (a vouch needs the signer to be the inviter)
    be.inject(selfState([g.member, g2.member], 0, 0));
    await until('g2', () => e.getChat(chatId)!.members.length === 3);
    await e.internals.ctx.chatsvc.handleVouch(chatId, g2.userId, { v: 1, t: 'member_add', userId: g.userId, deviceId: g.deviceId, fp: g.fp });
    expect(e.internals.ctx.contacts.get(g.userId)!.trust).toBe('awaiting');
    // server-claimed role does not matter either (member.role says 'admin')
    e.internals.ctx.members.get(chatId)!.set(g2.userId, { ...e.internals.ctx.members.get(chatId)!.get(g2.userId)!, role: 'admin' });
    await e.internals.ctx.chatsvc.handleVouch(chatId, g2.userId, { v: 1, t: 'member_add', userId: g.userId, deviceId: g.deviceId, fp: g.fp });
    expect(e.internals.ctx.contacts.get(g.userId)!.trust).toBe('awaiting');
    expect(be.frames.filter((f) => f.t === 'send_dm')).toEqual([]);

    // explicit user acceptance: now it receives our sender key
    await e.acceptMember(chatId, g.userId);
    expect(e.internals.ctx.contacts.get(g.userId)!.trust).toBe('unverified');
    await until('SKD sent', () => be.frames.some((f) => f.t === 'send_dm' && f.toDevice === g.deviceId));
    expect(e.getChat(chatId)!.members.find((m) => m.userId === g.userId)!.newMemberPending).toBe(false);
    expect(be.frames.some((f) => f.t === 'send_dm' && f.toDevice === g2.deviceId)).toBe(false);

    // a verified signer's vouch (with a matching fingerprint) upgrades g2 and sends it our key; a mismatching one rejects
    await e.internals.ctx.chatsvc.handleVouch(chatId, g.userId, { v: 1, t: 'member_add', userId: g2.userId, deviceId: g2.deviceId, fp: g2.fp });
    expect(e.internals.ctx.contacts.get(g2.userId)!.trust).toBe('awaiting'); // g is only 'unverified', not 'verified'
    e.internals.ctx.contacts.set(g.userId, { ...e.internals.ctx.contacts.get(g.userId)!, trust: 'verified' });
    await e.internals.ctx.chatsvc.handleVouch(chatId, g.userId, { v: 1, t: 'member_add', userId: g2.userId, deviceId: g2.deviceId, fp: g2.fp });
    expect(e.internals.ctx.contacts.get(g2.userId)!.trust).toBe('vouched');
    await until('SKD to g2', () => be.frames.some((f) => f.t === 'send_dm' && f.toDevice === g2.deviceId));
    await e.stop();
  });

  it('early vouches are persisted and honoured after a restart', async () => {
    const store = new MemoryStore();
    const { e, be, chatId, selfState, mk } = await boot({}, store);
    const verifiedPeer = await addPeer(e, chatId, { trust: 'verified' });
    const g = await ghost(be, verifiedPeer.userId);
    // the vouch arrives before the server announced the member
    await e.internals.ctx.chatsvc.handleVouch(chatId, verifiedPeer.userId, { v: 1, t: 'member_add', userId: g.userId, deviceId: g.deviceId, fp: g.fp });
    expect(await e.internals.ctx.store.getSetting('earlyVouches')).toEqual([[`${chatId}:${g.userId}:${verifiedPeer.userId}`, { fp: g.fp, by: verifiedPeer.userId }]]);
    await e.stop();
    const e2 = await mk();
    await e2.start();
    await until('online', () => e2.connectionState === 'connected');
    be.inject(selfState([g.member, { userId: verifiedPeer.userId, deviceId: verifiedPeer.deviceId, identityPub: b64(verifiedPeer.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }], 0, 0));
    await until('vouched after restart', () => e2.internals.ctx.contacts.get(g.userId)?.trust === 'vouched');
    await e2.stop();
  });

  it('forged `member leave/removed` frames for unknown chats or users change nothing', async () => {
    const { e, be, chatId } = await boot();
    be.inject({ t: 'member', chatId: newUuid(), op: 'removed', userId: newUuid() });
    be.inject({ t: 'member', chatId, op: 'leave', userId: newUuid() });
    be.inject({ t: 'member', chatId, op: 'join', userId: newUuid() }); // no bundle
    await sleep(60);
    expect(e.getChat(chatId)).toMatchObject({ state: 'active' });
    expect(e.getChat(chatId)!.members.length).toBe(1);
    await e.stop();
  });
});

describe('message identity and ordering helpers', () => {
  it('views are keyed by chatId:seq, so a duplicate clientMsgId under a new seq does not collide', async () => {
    const { e, chatId } = await boot();
    const ctx = e.internals.ctx;
    const rec = (seq: number) => ({ chatId, seq, clientMsgId: 'dup-client-id', senderDevice: 'd', senderUserId: 'u', ts: seq, outgoing: false, state: 'ok' as const, kind: 'text' as const, body: { v: 1 as const, t: 'text' as const, text: `m${seq}` } });
    await ctx.apply([put('messages', rec(1)), put('messages', rec(2))]);
    const { messages } = await e.loadLatest(chatId, 10);
    expect(messages.map((m) => m.key)).toEqual([`${chatId}:1`, `${chatId}:2`]);
    expect(new Set(messages.map((m) => m.key)).size).toBe(2);
    await e.stop();
  });
});

describe('chat-level trust (injection of members, kinds and contacts)', () => {
  it('never accepts a kind change for an existing chat', async () => {
    const errors: string[] = [];
    const { e, be, chatId } = await boot();
    e.events.on('error', (p) => errors.push(p.code));
    be.inject({ t: 'chat_state', chatId, kind: 'direct', lastSeq: 0, joinedSeq: 0, members: [{ userId: be.userId, deviceId: be.deviceId, identityPub: b64(e.internals.ctx.session.identityPub), role: 'admin', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }] });
    await until('rejected', () => errors.includes('BAD_CHAT_STATE'));
    expect(e.getChat(chatId)!.kind).toBe('group');
    await e.stop();
  });

  it('a third member of a direct chat is pending: no sender key, messages held, until accepted', async () => {
    const be = new FakeBackend();
    const { e } = await boot({}, new MemoryStore(), be);
    const chatId = await e.createChat('direct');
    const peer = await addPeer(e, chatId); // the peer fixed at join time (trusted)
    be.bundles.set(peer.deviceId, peer.bundle);
    const third = await ghost(be);
    const self = { userId: be.userId, deviceId: be.deviceId, identityPub: b64(e.internals.ctx.session.identityPub), role: 'admin', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    be.inject({ t: 'chat_state', chatId, kind: 'direct', lastSeq: 0, joinedSeq: 0, members: [self, { userId: peer.userId, deviceId: peer.deviceId, identityPub: b64(peer.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }, third.member] as never });
    await until('third pending', () => e.getChat(chatId)!.members.find((m) => m.userId === third.userId)?.newMemberPending);
    expect(e.getChat(chatId)!.members.find((m) => m.userId === peer.userId)!.newMemberPending).toBe(false);
    await e.internals.ctx.keys.distribute(chatId);
    const dms = be.frames.filter((f) => f.t === 'send_dm').map((f) => (f as { toDevice: string }).toDevice);
    expect(dms).toEqual([peer.deviceId]); // only the real peer
    await e.acceptMember(chatId, third.userId);
    await until('SKD to accepted', () => be.frames.some((f) => f.t === 'send_dm' && f.toDevice === third.deviceId));
    await e.stop();
  });

  it('a KNOWN contact added by the server to another group does not receive our sender key until vouched or accepted', async () => {
    const be = new FakeBackend();
    const { e, chatId: chat1, selfState } = await boot({}, new MemoryStore(), be);
    const known = await addPeer(e, chat1, { trust: 'verified' }); // verified contact from chat 1
    be.bundles.set(known.deviceId, known.bundle);
    const chat2 = await e.createChat('group', 'Second');
    const self = { userId: be.userId, deviceId: be.deviceId, identityPub: b64(e.internals.ctx.session.identityPub), role: 'admin', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    void selfState;
    be.inject({ t: 'chat_state', chatId: chat2, kind: 'group', lastSeq: 0, joinedSeq: 0, members: [self, { userId: known.userId, deviceId: known.deviceId, identityPub: b64(known.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }] as never });
    await until('pending in chat 2', () => e.getChat(chat2)!.members.find((m) => m.userId === known.userId)?.newMemberPending);
    expect(e.internals.ctx.contacts.get(known.userId)!.trust).toBe('verified'); // key authentic...
    expect(e.getChat(chat1)!.members.find((m) => m.userId === known.userId)!.newMemberPending).toBe(false); // ...and trusted in chat 1 only
    await e.internals.ctx.keys.distribute(chat2);
    expect(be.frames.some((f) => f.t === 'send_dm' && f.chatId === chat2)).toBe(false);
    await e.acceptMember(chat2, known.userId);
    await until('SKD for chat 2 after acceptance', () => be.frames.some((f) => f.t === 'send_dm' && f.chatId === chat2 && f.toDevice === known.deviceId));
    await e.stop();
  });

  it('a stalled catch-up does not open the rollback gate: messages stay queued unsealed', async () => {
    const { e, be, chatId } = await boot();
    const before = (await e.internals.ctx.keys.loadSender(chatId))!.chain.n;
    be.inject({ t: 'msgs', chatId, items: [], hasMore: true }); // hostile: claims more, delivers nothing
    await until('stalled', () => e.getChat(chatId)!.syncStalled);
    const id = await e.sendText(chatId, 'while stalled');
    await sleep(700); // longer than the seal retry timer
    const item = e.internals.ctx.outbox.get(id)!;
    expect(item.unsealed).toBe(true);
    expect(item.envelope.length).toBe(0);
    expect((await e.internals.ctx.keys.loadSender(chatId))!.chain.n).toBe(before);
    expect(be.frames.filter((f) => f.t === 'send').length).toBe(0);
    await e.stop();
  });
});

describe('catch-up watchdog', () => {
  it('a pull that gets no reply is re-requested once, then the socket is reconnected', async () => {
    const be = new FakeBackend();
    const { e, chatId, selfState } = await boot({ syncWatchdogMs: 120 }, new MemoryStore(), be);
    be.intercept = (_s, f) => f.t === 'sync_more' && !!f.ref?.startsWith('sync:'); // replies are lost
    const sockets = () => be.sockets.size;
    void sockets;
    const opened = be.frames.filter((f) => f.t === 'hello').length;
    be.inject(selfState([], 100, 0)); // server says 100 messages exist; the hello page never comes
    await until('re-requested', () => be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length >= 1 || false, 3000).catch(() => undefined);
    await until('reconnected', () => be.frames.filter((f) => f.t === 'hello').length > opened, 5000);
    const syncs = be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:'));
    expect(syncs.length).toBe(1); // exactly one re-request before giving up and reconnecting
    expect(syncs[0]).toMatchObject({ chatId, afterSeq: 0 });
    await e.stop();
  });

  it('any reply cancels the watchdog (no spurious retry or reconnect)', async () => {
    const be = new FakeBackend();
    const { e, chatId, selfState } = await boot({ syncWatchdogMs: 150 }, new MemoryStore(), be);
    const hellos = be.frames.filter((f) => f.t === 'hello').length;
    be.inject(selfState([], 100, 0));
    await sleep(40);
    be.inject({ t: 'msgs', chatId, items: [], hasMore: false });
    await sleep(500);
    expect(be.frames.filter((f) => f.t === 'hello').length).toBe(hellos);
    expect(be.frames.filter((f) => f.t === 'sync_more' && f.ref?.startsWith('sync:')).length).toBe(0);
    await e.stop();
  });
});
