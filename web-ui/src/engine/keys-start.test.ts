import { describe, expect, it } from 'vitest';
import { createSignedPrekey, generateIdentity } from '../crypto/identity';
import { ReceiverChain } from '../crypto/senderkey';
import { openSkd } from '../crypto/skd';
import { ChatService } from './chats';
import { KeyService } from './keys';
import { unb64, uuidToBytes } from './util';
import type { Ctx } from './ctx';

/** Who is owed the chain start (CK at the first counter): see KeyService.newSender. */
describe('KeyService.newSender: start recipients', () => {
  const member = (userId: string, deviceId: string, left = false) => ({ userId, deviceId, left });
  const contact = (userId: string, deviceId: string, trust: string, extra: object = {}) => [userId, { userId, deviceId, trust, ...extra }] as const;
  function make(members: ReturnType<typeof member>[], contacts: (readonly [string, object])[], trusted: string[]) {
    const ctx = {
      session: { userId: 'me', seal: async (_l: string, b: Uint8Array) => b },
      locks: { run: <T>(_k: string, fn: () => Promise<T>) => fn() },
      applyActive: async () => undefined,
      now: () => 1,
      activeMembers: () => members.filter((m) => !m.left),
      contacts: new Map(contacts),
      chatsvc: { isChatTrusted: (_c: string, u: string) => trusted.includes(u) },
    } as unknown as Ctx;
    return new KeyService(ctx);
  }

  it('lists every active member device, including ones not trusted yet (their SKD later starts at the first counter)', () => {
    const ks = make(
      [member('me', 'dm'), member('a', 'da'), member('b', 'db'), member('gone', 'dg', true)],
      [contact('a', 'da', 'verified'), contact('b', 'db', 'unverified')],
      ['a'], // b is a member we have not been vouched for yet
    );
    const st = ks.newSender('chat');
    expect(st.start?.recipients.sort()).toEqual(['da', 'db']);
    expect(st.start?.n).toBe(0);
    expect(ks.targetMembers('chat').map((t) => t.deviceId)).toEqual(['da']); // nothing is SENT to b before it is trusted
  });

  it('leaves out rejected contacts, unaccepted key changes and a device that is not the contact one', () => {
    const ks = make(
      [member('a', 'da'), member('r', 'dr'), member('k', 'dk'), member('o', 'do-new')],
      [contact('a', 'da', 'verified'), contact('r', 'dr', 'rejected'), contact('k', 'dk', 'verified', { pendingChange: {} }), contact('o', 'do-old', 'verified')],
      ['a', 'r', 'k', 'o'],
    );
    expect(ks.newSender('chat').start?.recipients).toEqual(['da']);
  });

  it('forgoStart (explicit trust-on-first-use) removes just that device: it then starts at the current counter', async () => {
    const ks = make([member('a', 'da'), member('b', 'db')], [contact('a', 'da', 'verified'), contact('b', 'db', 'awaiting')], ['a']);
    const st = ks.newSender('chat');
    await ks.forgoStart('chat', 'db');
    expect(st.start?.recipients).toEqual(['da']);
    await ks.forgoStart('chat', 'da');
    expect(st.start).toBeUndefined(); // nobody left: the chain key is wiped
  });
});

// ---- distribute(): what is actually sent, with real SKD crypto -------------------------------------------------------------------------

const CHAT = '11111111-1111-4111-8111-111111111111';
const dev = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

describe('KeyService.distribute: chain start', () => {
  type Peer = { userId: string; deviceId: string; ik: Awaited<ReturnType<typeof generateIdentity>>; spk: Awaited<ReturnType<typeof createSignedPrekey>> };
  async function peer(userId: string, n: number): Promise<Peer> {
    const ik = await generateIdentity();
    return { userId, deviceId: dev(n), ik, spk: await createSignedPrekey(ik, uuidToBytes(dev(n)), 7) };
  }
  async function world(peers: Peer[], trusted: string[]) {
    const me = await generateIdentity();
    const sent: { toDevice: string; payload: string }[] = [];
    const members = peers.map((p) => ({ userId: p.userId, deviceId: p.deviceId, left: false }));
    const contacts = new Map<string, Record<string, unknown>>(
      peers.map((p) => [p.userId, { userId: p.userId, deviceId: p.deviceId, identityPub: p.ik.publicRaw, trust: trusted.includes(p.userId) ? 'verified' : 'awaiting', spk: { keyId: 7, pub: p.spk.publicRaw, sig: p.spk.signature, fetchedAt: 1 } }]),
    );
    const trustedUsers = [...trusted];
    const ctx = {
      session: { userId: 'me', identity: me, deviceIdBytes: uuidToBytes(dev(9)), seal: async (_l: string, b: Uint8Array) => b },
      now: () => 1,
      online: () => true,
      isActive: () => true,
      chats: new Map([[CHAT, { state: 'active' }]]),
      pacer: { take: async () => undefined },
      events: { emit: () => undefined },
      send: (f: { toDevice: string; payload: string }) => (sent.push(f), true),
      locks: { run: <T>(_k: string, fn: () => Promise<T>) => fn() },
      applyActive: async () => undefined,
      activeMembers: () => members.filter((m) => !m.left),
      contacts,
      chatsvc: { isChatTrusted: (_c: string, u: string) => trustedUsers.includes(u) },
    } as unknown as Ctx;
    return { ks: new KeyService(ctx), sent, members, contacts, trustedUsers, ownPub: me.publicRaw };
  }
  const open = (w: { ownPub: Uint8Array }, p: Peer, payload: string) =>
    openSkd({ recipientSpkPrivateKey: p.spk.privateKey, recipientSpkPub: p.spk.publicRaw, recipientSpkId: 7, recipientDev: uuidToBytes(p.deviceId), senderIkPub: w.ownPub, expectedChatId: uuidToBytes(CHAT), expectedSenderDev: uuidToBytes(dev(9)), wire: unb64(payload) });
  const setup = world;

  it('withholds the start key from a member that is not trusted, sends it from n=0 once trusted, then wipes it', async () => {
    const a = await peer('a', 1);
    const b = await peer('b', 2);
    const w = await setup([a, b], ['a']);
    const st = w.ks.newSender(CHAT);
    const startCk = st.start!.ck;
    await st.chain.advance(); // messages sealed while b is only announced
    await st.chain.advance();
    await w.ks.distribute(CHAT);
    expect(w.sent.map((s) => s.toDevice)).toEqual([a.deviceId]); // nothing for b
    expect(st.start?.recipients).toContain(b.deviceId); // still owed
    expect(startCk.some((x) => x !== 0)).toBe(true);
    w.contacts.get('b')!.trust = 'vouched';
    w.trustedUsers.push('b');
    await w.ks.distribute(CHAT);
    expect(w.sent.map((s) => s.toDevice)).toEqual([a.deviceId, b.deviceId]);
    const got = await open(w, b, w.sent[1]!.payload);
    expect(got.nStart).toBe(0); // from the first counter: the two messages sealed meanwhile are readable
    const gotA = await open(w, a, w.sent[0]!.payload);
    expect(gotA.nStart).toBe(0);
    expect(st.start).toBeUndefined();
    expect(startCk.every((x) => x === 0)).toBe(true); // wiped when nobody is owed any more
  });

  it('explicit trust-on-first-use (forgoStart) starts at the current counter: earlier counters are REPLAY', async () => {
    const a = await peer('a', 1);
    const b = await peer('b', 2);
    const w = await setup([a, b], ['a']);
    const st = w.ks.newSender(CHAT);
    for (let i = 0; i < 3; i++) await st.chain.advance();
    await w.ks.forgoStart(CHAT, b.deviceId);
    w.contacts.get('b')!.trust = 'unverified';
    w.trustedUsers.push('b');
    await w.ks.distribute(CHAT);
    const got = await open(w, b, w.sent.find((s) => s.toDevice === b.deviceId)!.payload);
    expect(got.nStart).toBe(3);
    const rc = ReceiverChain.create(got.skId, got.nStart, got.ck);
    await expect(rc.exclusive(() => rc.derive(1, 0))).rejects.toMatchObject({ code: 'REPLAY' });
  });

  it('a removed member is not handed the start key; a new device after a key change starts at the current counter', async () => {
    const a = await peer('a', 1);
    const b = await peer('b', 2);
    const c = await peer('c', 3);
    const w = await setup([a, b, c], ['a', 'b', 'c']);
    const st = w.ks.newSender(CHAT);
    expect(st.start?.recipients.sort()).toEqual([a.deviceId, b.deviceId, c.deviceId].sort());
    w.members.find((m) => m.userId === 'b')!.left = true; // removed before it got the key
    // c re-keys: a new device for the same user (adopted through a verified continuity chain); it was not in the start list
    const c2 = await peer('c', 4);
    w.members.find((m) => m.userId === 'c')!.deviceId = c2.deviceId;
    Object.assign(w.contacts.get('c')!, { deviceId: c2.deviceId, identityPub: c2.ik.publicRaw, spk: { keyId: 7, pub: c2.spk.publicRaw, sig: c2.spk.signature, fetchedAt: 1 } });
    await st.chain.advance();
    await st.chain.advance();
    await w.ks.distribute(CHAT);
    expect(w.sent.map((s) => s.toDevice).sort()).toEqual([a.deviceId, c2.deviceId].sort()); // nothing for b
    expect((await open(w, c2, w.sent.find((s) => s.toDevice === c2.deviceId)!.payload)).nStart).toBe(2);
    expect((await open(w, a, w.sent.find((s) => s.toDevice === a.deviceId)!.payload)).nStart).toBe(0);
    expect(st.start).toBeUndefined(); // c's old device is gone, b left: wiped
    // rotation: the next chain does not list b and wipes the old start
    const st2 = w.ks.newSender(CHAT, st);
    expect(st2.start?.recipients).not.toContain(b.deviceId);
  });
});

describe('ChatService.acceptMember -> KeyService.forgoStart', () => {
  it('an explicit accept of a not-yet-trusted member drops it from the start list BEFORE the key is distributed; an already trusted one is left alone', async () => {
    const calls: string[] = [];
    const chat = { chatId: CHAT, state: 'active', trustedUsers: ['me'] as string[] };
    const ctx = {
      session: { userId: 'me' },
      chats: new Map([[CHAT, chat]]),
      members: new Map([[CHAT, new Map([['b', { userId: 'b', deviceId: 'db' }]])]]),
      contacts: new Map<string, unknown>([['b', { userId: 'b', deviceId: 'db', trust: 'awaiting' }]]),
      locks: { run: <T>(_k: string, fn: () => Promise<T>) => fn() },
      apply: async () => undefined,
      emitChats: () => undefined,
      keys: { forgoStart: async (_c: string, d: string) => void calls.push(`forgo:${d}`), distribute: async () => void calls.push('distribute'), drainHeld: async () => undefined },
      msgs: { retryPending: async () => undefined },
    } as unknown as Ctx;
    const cs = new ChatService(ctx);
    await cs.acceptMember(CHAT, 'b');
    expect(calls).toEqual(['forgo:db', 'distribute']);
    calls.length = 0;
    await cs.acceptMember(CHAT, 'b'); // already trusted in the chat now: nothing to forgo
    expect(calls).toEqual([]);
  });
});
