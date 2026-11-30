// @vitest-environment node
/** Non-admin members may invite, so any verified member may vouch for the joiner THEY invited: positive and negative cases. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { createSignedPrekey, fingerprint, generateIdentity } from '../crypto';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { b64, hex, newUuid, uuidToBytes } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

async function boot() {
  const be = new FakeBackend();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(20);
  const ctx = e.internals.ctx;
  const state = (cid: string, members: object[]) => ({
    t: 'chat_state' as const, chatId: cid, kind: 'group' as const, lastSeq: 0, joinedSeq: 0,
    members: [{ userId: be.userId, deviceId: be.deviceId, identityPub: b64(ctx.session.identityPub), role: 'admin' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }, ...members] as never,
  });
  return { e, be, chatId, ctx, state };
}

async function ghost(be: FakeBackend, invitedBy?: string) {
  const id = await generateIdentity(false);
  const deviceId = newUuid();
  const userId = newUuid();
  const spk = await createSignedPrekey(id, uuidToBytes(deviceId), 1, false);
  be.bundles.set(deviceId, { deviceId, userId, identityPub: b64(id.publicRaw), spk: { keyId: 1, pub: b64(spk.publicRaw), sig: b64(spk.signature) } });
  return { userId, deviceId, fp: hex(await fingerprint(id.publicRaw)), member: { userId, deviceId, identityPub: b64(id.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false, ...(invitedBy ? { invitedBy } : {}) } };
}
const peerMember = (p: { userId: string; deviceId: string; identity: { publicRaw: Uint8Array } }, extra: object = {}) => ({ userId: p.userId, deviceId: p.deviceId, identityPub: b64(p.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false, ...extra });
const vouch = (g: { userId: string; deviceId: string; fp: string }, extra: object = {}) => ({ v: 1 as const, t: 'member_add' as const, userId: g.userId, deviceId: g.deviceId, fp: g.fp, ...extra });

describe('vouch by an ordinary (non-admin) member', () => {
  it('accepts a vouch from a verified, active, non-admin member for the joiner it invited; roles are untouched', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' }); // A (us, admin) invited B: verified through the join proof
    const c = await ghost(be, b.userId); // C joined through B's invite
    be.inject(state(chatId, [peerMember(b), c.member]));
    await until('announced', () => ctx.members.get(chatId)!.has(c.userId) && ctx.contacts.has(c.userId));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('awaiting');
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(c));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('vouched');
    expect(ctx.chatsvc.isChatTrusted(chatId, c.userId)).toBe(true);
    expect(ctx.members.get(chatId)!.get(c.userId)!.role).toBe('member'); // no promotion
    expect(ctx.members.get(chatId)!.get(b.userId)!.role).toBe('member');
    await e.stop();
  });

  it('ignores a vouch for a user the server never joined, and a later announcement does not make it trusted unless the signer is the inviter', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const forged = await ghost(be); // never announced
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(forged));
    expect(ctx.contacts.has(forged.userId)).toBe(false);
    expect(ctx.chatsvc.isChatTrusted(chatId, forged.userId)).toBe(false);
    // the server later announces it, but as invited by somebody else (or by nobody): the early vouch is not usable
    const other = await addPeer(e, chatId, { trust: 'verified' });
    be.inject(state(chatId, [peerMember(b), peerMember(other), { ...forged.member, invitedBy: other.userId }]));
    await until('announced', () => ctx.members.get(chatId)!.has(forged.userId) && ctx.contacts.has(forged.userId));
    await sleep(40);
    expect(ctx.contacts.get(forged.userId)!.trust).toBe('awaiting');
    expect(ctx.chatsvc.isChatTrusted(chatId, forged.userId)).toBe(false);
    expect(e.getChat(chatId)!.members.find((m) => m.userId === forged.userId)!.newMemberPending).toBe(true);
    await e.stop();
  });

  it('ignores a vouch for a member invited by someone else, for the signer itself, and from an unverified signer', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const d = await addPeer(e, chatId, { trust: 'unverified' });
    const x = await ghost(be, d.userId); // invited by D, not by B
    be.inject(state(chatId, [peerMember(b), peerMember(d), x.member]));
    await until('announced', () => ctx.members.get(chatId)!.has(x.userId) && ctx.contacts.has(x.userId));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(x));
    expect(ctx.contacts.get(x.userId)!.trust).toBe('awaiting');
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ userId: b.userId, deviceId: b.deviceId, fp: b.fpHex })); // self
    await ctx.chatsvc.handleVouch(chatId, d.userId, vouch(x)); // D is only 'unverified'
    expect(ctx.contacts.get(x.userId)!.trust).toBe('awaiting');
    expect(ctx.chatsvc.isChatTrusted(chatId, x.userId)).toBe(false);
    await e.stop();
  });

  it('ignores a vouch from a member who left, and for a joiner who left', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghost(be, b.userId);
    be.inject(state(chatId, [peerMember(b, { left: true }), c.member]));
    await until('announced', () => ctx.members.get(chatId)!.has(c.userId) && ctx.contacts.has(c.userId));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(c));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('awaiting');
    expect(ctx.chatsvc.isChatTrusted(chatId, c.userId)).toBe(false);
    // the joiner left: nothing to trust
    const b2 = await addPeer(e, chatId, { trust: 'verified' });
    const c2 = await ghost(be, b2.userId);
    be.inject(state(chatId, [peerMember(b), peerMember(b2), c.member, { ...c2.member, left: true }]));
    await sleep(40);
    await ctx.chatsvc.handleVouch(chatId, b2.userId, vouch(c2));
    expect(ctx.chatsvc.isChatTrusted(chatId, c2.userId)).toBe(false);
    await e.stop();
  });

  it('a vouch with the wrong fingerprint or device marks the joiner rejected and trusts nobody', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const errors: string[] = [];
    e.events.on('error', (p) => errors.push(p.code));
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghost(be, b.userId);
    be.inject(state(chatId, [peerMember(b), c.member]));
    await until('announced', () => ctx.members.get(chatId)!.has(c.userId) && ctx.contacts.has(c.userId));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ ...c, fp: 'ab'.repeat(32) }));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('rejected');
    expect(errors).toContain('VOUCH_MISMATCH');
    expect(ctx.chatsvc.isChatTrusted(chatId, c.userId)).toBe(false);
    // a mismatching vouch for somebody else's invitee does not even reject
    const d = await addPeer(e, chatId, { trust: 'verified' });
    const x = await ghost(be, d.userId);
    be.inject(state(chatId, [peerMember(b), peerMember(d), c.member, x.member]));
    await until('x announced', () => ctx.members.get(chatId)!.has(x.userId) && ctx.contacts.has(x.userId));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ ...x, fp: 'cd'.repeat(32) }));
    expect(ctx.contacts.get(x.userId)!.trust).toBe('awaiting');
    await e.stop();
  });

  it('a vouch sent in one chat does not trust anybody in another chat', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const other = await e.createChat('group', 'H');
    const b = await addPeer(e, chatId, { trust: 'verified' });
    ctx.members.get(other)?.set(b.userId, { ...ctx.members.get(chatId)!.get(b.userId)!, chatId: other });
    const c = await ghost(be, b.userId);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(c)); // early vouch, naming chat 1
    be.inject(state(other, [peerMember(b), c.member])); // the server announces C in chat 2 (also invited by B)
    await until('announced in other', () => ctx.members.get(other)?.has(c.userId) && ctx.contacts.has(c.userId));
    await sleep(40);
    expect(ctx.chatsvc.isChatTrusted(other, c.userId)).toBe(false);
    expect(ctx.contacts.get(c.userId)!.trust).toBe('awaiting');
    await e.stop();
  });

  it('an early vouch from the inviter is honoured when the server announces the joiner; one from a member who left is not', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghost(be, b.userId);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(c));
    be.inject(state(chatId, [peerMember(b), c.member]));
    await until('vouched', () => ctx.contacts.get(c.userId)?.trust === 'vouched');
    const b2 = await addPeer(e, chatId, { trust: 'verified' });
    const c2 = await ghost(be, b2.userId);
    await ctx.chatsvc.handleVouch(chatId, b2.userId, vouch(c2));
    be.inject(state(chatId, [peerMember(b), peerMember(b2, { left: true }), c.member, c2.member]));
    await until('c2 announced', () => ctx.contacts.has(c2.userId));
    await sleep(40);
    expect(ctx.contacts.get(c2.userId)!.trust).toBe('awaiting');
    await e.stop();
  });

  it('`others` count only from OUR OWN inviter', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    // we are not the admin here: we joined through B
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const a = await ghost(be); // the group creator, announced by the server
    const d = await ghost(be);
    const selfRec = { userId: be.userId, deviceId: be.deviceId, identityPub: b64(ctx.session.identityPub), role: 'member' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    const mk = (invitedBy?: string) => ({ ...state(chatId, [peerMember(b), a.member, d.member]), members: [{ ...selfRec, ...(invitedBy ? { invitedBy } : {}) }, peerMember(b), a.member, d.member] as never });
    be.inject(mk(d.userId)); // we were invited by D, not B
    await until('members', () => ctx.members.get(chatId)!.has(a.userId) && ctx.contacts.has(a.userId));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ userId: newUuid(), deviceId: newUuid(), fp: 'ee'.repeat(32) }, { others: [{ userId: a.userId, deviceId: a.deviceId, fp: a.fp }] }));
    expect(ctx.chatsvc.isChatTrusted(chatId, a.userId)).toBe(false);
    be.inject(mk(b.userId)); // now B is our inviter
    await until('invitedBy updated', () => ctx.members.get(chatId)!.get(be.userId)!.invitedBy === b.userId);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ userId: newUuid(), deviceId: newUuid(), fp: 'ee'.repeat(32) }, { others: [{ userId: a.userId, deviceId: a.deviceId, fp: a.fp }] }));
    expect(ctx.chatsvc.isChatTrusted(chatId, a.userId)).toBe(true);
    expect(ctx.members.get(chatId)!.get(a.userId)!.role).toBe('member');
    await e.stop();
  });

  it('a non-admin verified member may set the first group name (inviter hands it over) but cannot change an existing one', async () => {
    const { e, be, chatId, ctx, state } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    be.inject(state(chatId, [peerMember(b)]));
    await until('b', () => ctx.members.get(chatId)!.has(b.userId));
    await ctx.chatsvc.applyMeta(chatId, b.userId, 'Hijacked'); // "G" is already set
    expect(ctx.chats.get(chatId)!.name).toBe('G');
    // a chat that never had a name (no shared state is mutated: the first chat is left alone)
    const nameless = await e.createChat('group');
    expect(ctx.chats.get(nameless)!.name).toBeUndefined();
    be.inject(state(nameless, [peerMember(b)]));
    await until('b in nameless', () => ctx.members.get(nameless)?.has(b.userId));
    await ctx.chatsvc.applyMeta(nameless, b.userId, 'FromInviter');
    expect(ctx.chats.get(nameless)!.name).toBe('FromInviter');
    await ctx.chatsvc.applyMeta(nameless, b.userId, 'Again'); // a second change from a non-admin is refused
    expect(ctx.chats.get(nameless)!.name).toBe('FromInviter');
    await e.stop();
  });

  it('early vouches: malformed ids are never stored; they are pruned when we leave or are removed from the chat', async () => {
    const { e, be, chatId, ctx } = await boot();
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghost(be, b.userId);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ ...c, userId: `${c.userId}:${newUuid()}` })); // ':' inside an id would forge a key
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ ...c, userId: c.userId.toUpperCase() }));
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch({ ...c, userId: 'not-a-uuid' }));
    expect(await ctx.store.getSetting('earlyVouches')).toBeUndefined();
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouch(c));
    expect(await ctx.store.getSetting<unknown[]>('earlyVouches')).toHaveLength(1);
    be.inject({ t: 'removed', chatId } as never);
    await until('closed', () => e.getChat(chatId)!.state !== 'active');
    await until('pruned', async () => ((await ctx.store.getSetting<unknown[]>('earlyVouches')) ?? []).length === 0);
    await e.stop();
  });
});
