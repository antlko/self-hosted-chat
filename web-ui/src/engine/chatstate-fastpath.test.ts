// @vitest-environment node
/** chat_state no-op fast path: an unchanged resend (every hello, every chat) writes/hashes/emits nothing; ANY difference, and every key-change / continuity situation, takes the full path. */
import { describe, expect, it, vi } from 'vitest';
import { createSignedPrekey, generateIdentity } from '../crypto';
import { moveLink, newDev } from '../crypto/continuity.test-util';
import type { ChatStateBody, WireLink } from '../api/types';
import { type Seeded, seedEngine } from './seed.test-util';
import { addPeer } from './peer.test-util';
import { b64, newUuid, uuidToBytes } from './util';

vi.setConfig({ testTimeout: 30_000 });

async function probe(n = 3) {
  const sd = await seedEngine(n, { start: true });
  const ctx = sd.e.internals.ctx;
  const apply = vi.spyOn(ctx.store, 'apply');
  const digest = vi.spyOn(crypto.subtle, 'digest');
  const evaluate = vi.spyOn(ctx.chatsvc, 'evaluateMember');
  const retry = vi.spyOn(ctx.msgs, 'retryPending');
  const distribute = vi.spyOn(ctx.keys, 'distribute');
  const emits: string[][] = [];
  const keyChanges: string[] = [];
  const pendings: string[] = [];
  sd.e.events.on('chats', (p) => emits.push(p.chatIds));
  sd.e.events.on('keyChange', (p) => keyChanges.push(p.userId));
  sd.e.events.on('newMemberPending', (p) => pendings.push(p.userId));
  const reset = () => {
    apply.mockClear();
    digest.mockClear();
    evaluate.mockClear();
    retry.mockClear();
    distribute.mockClear();
    emits.length = 0;
  };
  const feed = async (st: ChatStateBody) => {
    await ctx.chatsvc.applyChatState(st);
    await ctx.locks.drain();
  };
  return { sd, ctx, apply, digest, evaluate, retry, distribute, emits, keyChanges, pendings, reset, feed };
}
type P = Awaited<ReturnType<typeof probe>>;
const peerOf = (st: ChatStateBody, sd: Seeded, i: number) => st.members.findIndex((m) => m.userId === sd.chats[i]!.peer.userId);

describe('equal chat_state', () => {
  it('writes nothing, hashes nothing, evaluates nobody, emits nothing; keeps the same in-memory records', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    await p.feed(sd.stateOf(0)); // the first one after boot also looks for parked messages
    p.reset();
    const chatBefore = ctx.chats.get(sd.chats[0]!.chatId)!;
    const membersBefore = ctx.members.get(sd.chats[0]!.chatId)!;
    for (let k = 0; k < 3; k++) await p.feed(sd.stateOf(0));
    expect(p.apply).not.toHaveBeenCalled();
    expect(p.digest).not.toHaveBeenCalled();
    expect(p.evaluate).not.toHaveBeenCalled();
    expect(p.emits).toEqual([]);
    expect(p.retry).not.toHaveBeenCalled(); // nothing changed since the last look
    expect(p.distribute).toHaveBeenCalledTimes(3); // sender chains are re-read in this mode (no lock provider): always asked
    expect(ctx.chats.get(sd.chats[0]!.chatId)).toBe(chatBefore);
    expect(ctx.members.get(sd.chats[0]!.chatId)).toBe(membersBefore);
    await sd.e.stop();
  });

  it('the first chat_state per chat after a boot still retries parked messages (once)', async () => {
    const p = await probe();
    await p.ctx.chatsvc.loadState();
    p.reset();
    await p.feed(p.sd.stateOf(1));
    await p.feed(p.sd.stateOf(1));
    expect(p.retry.mock.calls.filter((c) => c[0] === p.sd.chats[1]!.chatId)).toHaveLength(1);
    expect(p.apply).not.toHaveBeenCalled();
    await p.sd.e.stop();
  });

  it('with the sender chain cached (browser mode): nothing owed = distribute is not even asked', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    ctx.rereadSender = false;
    await p.feed(sd.stateOf(0));
    p.reset();
    for (let k = 0; k < 3; k++) await p.feed(sd.stateOf(0));
    expect(p.distribute).not.toHaveBeenCalled();
    await sd.e.stop();
  });

  it('a member without our sender key is still served: distribute runs on an unchanged resend', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const st = (await ctx.keys.loadSender(sd.chats[0]!.chatId))!;
    ctx.rereadSender = false;
    st.distributed.delete(sd.chats[0]!.peer.deviceId);
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.distribute).toHaveBeenCalledWith(sd.chats[0]!.chatId);
    expect(p.apply).not.toHaveBeenCalled();
    await sd.e.stop();
  });
});

describe('every single difference takes the full path', () => {
  const cases: [string, (st: ChatStateBody, i: number, p: P) => void | Promise<void>][] = [
    ['peer role', (st, i, p) => void (st.members[peerOf(st, p.sd, i)]!.role = 'admin')],
    ['peer left', (st, i, p) => void (st.members[peerOf(st, p.sd, i)]!.left = true)],
    ['peer joinedSeq', (st, i, p) => void ((st.members[peerOf(st, p.sd, i)]!.joinedSeq = 1), (st.lastSeq = 1))],
    ['peer deliveredSeq', (st, i, p) => void ((st.lastSeq = 4), (st.members[peerOf(st, p.sd, i)]!.deliveredSeq = 2))],
    ['peer readSeq', (st, i, p) => void ((st.lastSeq = 4), (st.members[peerOf(st, p.sd, i)]!.readSeq = 3))],
    ['peer invitedBy', (st, i, p) => void (st.members[peerOf(st, p.sd, i)]!.invitedBy = newUuid())],
    ['peer joinProof', (st, i, p) => void (st.members[peerOf(st, p.sd, i)]!.joinProof = b64(new Uint8Array(32).fill(7)))],
    ['peer joinProof bytes (both sides set)', async (st, i, p) => {
      const { chatId, peer } = p.sd.chats[i]!;
      const held = p.ctx.members.get(chatId)!;
      held.set(peer.userId, { ...held.get(peer.userId)!, joinProof: new Uint8Array(32).fill(1) });
      st.members[peerOf(st, p.sd, i)]!.joinProof = b64(new Uint8Array(32).fill(2));
    }],
    ['my role', (st, i, p) => void (st.members[1 - peerOf(st, p.sd, i)]!.role = 'admin')],
    ['my readSeq', (st, i, p) => void ((st.lastSeq = 4), (st.members[1 - peerOf(st, p.sd, i)]!.readSeq = 2))],
    ['lastSeq', (st) => void (st.lastSeq = 9)],
    ['joinedSeq', (st) => void ((st.lastSeq = 9), (st.joinedSeq = 3))],
    ['removed member', (st, i, p) => void st.members.splice(peerOf(st, p.sd, i), 1)],
    ['new member', (st) => void st.members.push({ userId: newUuid(), deviceId: newUuid(), identityPub: b64(new Uint8Array(65).fill(4)), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false })],
    ['chat state (left -> rejoined)', (_st, i, p) => void (p.ctx.chats.set(p.sd.chats[i]!.chatId, { ...p.ctx.chats.get(p.sd.chats[i]!.chatId)!, state: 'left' }))],
  ];
  for (const [name, mutate] of cases) {
    it(name, async () => {
      const p = await probe();
      const { sd } = p;
      await p.feed(sd.stateOf(0));
      const st = sd.stateOf(0);
      await mutate(st, 0, p);
      p.reset();
      await p.feed(st);
      expect(p.apply, 'the difference must be written').toHaveBeenCalled();
      expect(p.emits.flat()).toContain(sd.chats[0]!.chatId);
      await sd.e.stop();
    });
  }
});

describe('key-change detection is untouched', () => {
  it('a new identity key with the SAME deviceId: pendingChange + keyChange, not adopted, exactly the old flow', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const st = sd.stateOf(0);
    const i = peerOf(st, sd, 0);
    const other = (await generateIdentity(false)).publicRaw;
    st.members[i]!.identityPub = b64(other);
    p.reset();
    await p.feed(st);
    const ct = ctx.contacts.get(sd.chats[0]!.peer.userId)!;
    expect(ct.pendingChange?.deviceId).toBe(sd.chats[0]!.peer.deviceId);
    expect(ct.pendingChange?.identityPub).toEqual(other);
    expect(ct.identityPub).toEqual(sd.chats[0]!.peer.identityPub); // the pin did not move
    expect(p.keyChanges).toEqual([sd.chats[0]!.peer.userId]);
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(sd.e.getChat(sd.chats[0]!.chatId)!.blockedBy).toEqual([sd.chats[0]!.peer.userId]);
    await sd.e.stop();
  });

  it('held member already carries a new key while the contact is still pinned to the old one: the equal resend is a key change, not a no-op', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const { chatId, peer } = sd.chats[0]!;
    const other = (await generateIdentity(false)).publicRaw;
    ctx.members.get(chatId)!.set(peer.userId, { ...ctx.members.get(chatId)!.get(peer.userId)!, identityPub: other });
    p.reset();
    await p.feed(sd.stateOf(0)); // equal to the held member, different from the contact
    expect(ctx.contacts.get(peer.userId)!.pendingChange?.identityPub).toEqual(other);
    expect(p.keyChanges).toEqual([peer.userId]);
    await sd.e.stop();
  });

  it('a different deviceId with the same key: pendingChange', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const st = sd.stateOf(0);
    const nd = newUuid();
    st.members[peerOf(st, sd, 0)]!.deviceId = nd;
    p.reset();
    await p.feed(st);
    expect(ctx.contacts.get(sd.chats[0]!.peer.userId)!.pendingChange?.deviceId).toBe(nd);
    expect(p.keyChanges).toHaveLength(1);
    await sd.e.stop();
  });

  it('a repeat of an unaccepted key change stays on the evaluate path (never silently "settled")', async () => {
    const p = await probe();
    const { sd } = p;
    const st = sd.stateOf(0);
    st.members[peerOf(st, sd, 0)]!.deviceId = newUuid();
    await p.feed(st);
    p.reset();
    await p.feed(st);
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    await sd.e.stop();
  });

  it('the server reverting to the pinned key clears a pending change (full path)', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const st = sd.stateOf(0);
    const bad = sd.stateOf(0);
    bad.members[peerOf(bad, sd, 0)]!.deviceId = newUuid();
    await p.feed(bad);
    expect(ctx.contacts.get(sd.chats[0]!.peer.userId)!.pendingChange).toBeDefined();
    // our held member record is now the announced (new) one; the server goes back to the pinned key
    p.reset();
    await p.feed(st);
    expect(ctx.contacts.get(sd.chats[0]!.peer.userId)!.pendingChange).toBeUndefined();
    expect(p.evaluate).toHaveBeenCalled();
    await sd.e.stop();
  });

  it('an equal resend while a key change is pending still runs evaluateMember (member equal, contact not settled)', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const c = sd.chats[0]!.peer;
    ctx.contacts.set(c.userId, { ...c, pendingChange: { identityPub: c.identityPub, deviceId: newUuid(), detectedAt: 1 } });
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(ctx.contacts.get(c.userId)!.pendingChange).toBeUndefined(); // reverted to the pinned key
    await sd.e.stop();
  });

  it('a contact owing a rotation: the hello still runs the retry (evaluateMember -> finishRotations)', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const c = sd.chats[0]!.peer;
    ctx.contacts.set(c.userId, { ...c, rotateOwed: [sd.chats[0]!.chatId] });
    const fin = vi.spyOn(ctx.chatsvc as unknown as { finishRotations: (u: string) => Promise<void> }, 'finishRotations').mockResolvedValue();
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(fin).toHaveBeenCalledWith(c.userId);
    await sd.e.stop();
  });

  it('a contact still awaiting a verdict is evaluated even when the member record is equal and the user is already chat-trusted', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const c = sd.chats[0]!.peer;
    ctx.contacts.set(c.userId, { ...c, trust: 'awaiting' });
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    await sd.e.stop();
  });

  it('a contact pinned to another deviceId (no pendingChange recorded) is evaluated even when the member record is equal', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const c = sd.chats[0]!.peer;
    ctx.contacts.set(c.userId, { ...c, deviceId: newUuid() });
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(ctx.contacts.get(c.userId)!.pendingChange?.deviceId).toBe(c.deviceId);
    await sd.e.stop();
  });

  it('a failing first look for parked messages is not remembered: the next unchanged hello retries, and then the repeats stop', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    await ctx.chatsvc.loadState();
    const id = sd.chats[0]!.chatId;
    p.reset();
    p.retry.mockRejectedValueOnce(new Error('store down'));
    await expect(p.feed(sd.stateOf(0))).rejects.toThrow('store down');
    await p.feed(sd.stateOf(0));
    expect(p.retry.mock.calls.filter((x) => x[0] === id)).toHaveLength(2);
    await p.feed(sd.stateOf(0));
    expect(p.retry.mock.calls.filter((x) => x[0] === id)).toHaveLength(2);
    await sd.e.stop();
  });

  it('an untrusted member (not in the chat trusted set) is evaluated every time, as before', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    const ch = ctx.chats.get(sd.chats[0]!.chatId)!;
    ctx.chats.set(ch.chatId, { ...ch, trustedUsers: [ctx.session.userId] });
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(p.pendings).toEqual([sd.chats[0]!.peer.userId]);
    await sd.e.stop();
  });

  it('an unknown contact is evaluated and created (awaiting)', async () => {
    const p = await probe();
    const { sd, ctx } = p;
    ctx.contacts.delete(sd.chats[0]!.peer.userId);
    p.reset();
    await p.feed(sd.stateOf(0));
    expect(p.evaluate).toHaveBeenCalledTimes(1);
    expect(ctx.contacts.get(sd.chats[0]!.peer.userId)!.trust).toBe('awaiting');
    await sd.e.stop();
  });
});

describe('continuity (links) is untouched', () => {
  it('a verified move chain on a resend: adopted exactly like the full path, trust kept', async () => {
    const p = await probe(1);
    const { sd, ctx } = p;
    const chatId = sd.chats[0]!.chatId;
    const peer = await addPeer(sd.e, chatId, { trust: 'verified' });
    const nd = await newDev();
    const spk = await createSignedPrekey(nd.identity, uuidToBytes(nd.deviceId), 1, false);
    sd.be.bundles.set(nd.deviceId, { deviceId: nd.deviceId, userId: peer.userId, identityPub: b64(nd.identity.publicRaw), spk: { keyId: 1, pub: b64(spk.publicRaw), sig: b64(spk.signature) } });
    const eq = sd.stateOf(0);
    await p.feed(eq); // equal: nothing
    p.reset();
    const link = (await moveLink(peer.userId, { deviceId: peer.deviceId, identity: peer.identity }, nd, Date.now() - 5000)) as WireLink;
    const st = sd.stateOf(0);
    const i = st.members.findIndex((m) => m.userId === peer.userId);
    st.members[i] = { ...st.members[i]!, deviceId: nd.deviceId, identityPub: b64(nd.identity.publicRaw), links: [link] };
    await p.feed(st);
    const ct = ctx.contacts.get(peer.userId)!;
    expect(ct.deviceId).toBe(nd.deviceId);
    expect(ct.trust).toBe('verified');
    expect(ct.pendingChange).toBeUndefined();
    expect(ct.moved).toMatchObject({ kind: 'move' });
    expect(p.keyChanges).toEqual([]);
    await sd.e.stop();
  });
});
