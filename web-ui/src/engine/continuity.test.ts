// @vitest-environment node
/** Continuity chains in the engine: a verified chain keeps trust and avoids the blocking warning; anything else is the old key-change flow. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { createSignedPrekey, fingerprint, fromBase64Url, generateIdentity, sealSkd, toBase64Url, ReceiverChain, SenderChain } from '../crypto';
import { type Dev, moveLink, newDev, recoveryLink } from '../crypto/continuity.test-util';
import type { WireLink } from '../api/types';
import { vectors as V } from '../crypto/helpers.test-util';
import { MemoryStore } from '../store/memory';
import { type MemberRecord, put } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { b64, hex, newUuid, unhex, uuidToBytes } from './util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
const DAY = 86_400_000;

async function boot(nowFn?: () => number) {
  const be = new FakeBackend();
  const clock = { offset: 0 };
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, now: nowFn ?? (() => Date.now() + clock.offset) });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(20);
  const ctx = e.internals.ctx;
  const state = (cid: string, members: object[], kind: 'group' | 'direct' = 'group') => ({
    t: 'chat_state' as const, chatId: cid, kind, lastSeq: 0, joinedSeq: 0,
    members: [{ userId: be.userId, deviceId: be.deviceId, identityPub: b64(ctx.session.identityPub), role: 'admin' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false }, ...members] as never,
  });
  const rotations: { chatId: string; reason: string }[] = [];
  e.events.on('rotation', (p) => rotations.push({ chatId: p.chatId, reason: p.reason }));
  const keyChanges: string[] = [];
  e.events.on('keyChange', (p) => keyChanges.push(p.userId));
  const errors: string[] = [];
  e.events.on('error', (p) => errors.push(String(p.code)));
  return { e, be, chatId, ctx, state, clock, rotations, keyChanges, errors };
}
type Env = Awaited<ReturnType<typeof boot>>;

type PeerLike = { userId: string; deviceId: string; identity: { publicRaw: Uint8Array } };
const member = (p: PeerLike, links?: WireLink[]) => ({ userId: p.userId, deviceId: p.deviceId, identityPub: b64(p.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false, ...(links ? { links } : {}) });

async function registerBundle(be: FakeBackend, userId: string, d: Dev) {
  const spk = await createSignedPrekey(d.identity, uuidToBytes(d.deviceId), 1, false);
  be.bundles.set(d.deviceId, { deviceId: d.deviceId, userId, identityPub: b64(d.identity.publicRaw), spk: { keyId: 1, pub: b64(spk.publicRaw), sig: b64(spk.signature) } });
}

/** Put an existing peer into a second chat (same user, same pinned key). */
async function share(env: Env, p: { userId: string; deviceId: string; identity: { publicRaw: Uint8Array } }, name: string): Promise<string> {
  const chat2 = await env.e.createChat('group', name);
  const m: MemberRecord = { chatId: chat2, userId: p.userId, deviceId: p.deviceId, identityPub: p.identity.publicRaw, role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
  await env.ctx.locks.run(chat2, async () => {
    const ch = env.ctx.chats.get(chat2)!;
    const next = { ...ch, trustedUsers: [...(ch.trustedUsers ?? []), p.userId] };
    await env.ctx.apply([put('members', m), put('chats', next)]);
    env.ctx.members.get(chat2)!.set(p.userId, m);
    env.ctx.chats.set(chat2, next);
  });
  return chat2;
}

const asDev = (p: { deviceId: string; identity: Dev['identity'] }): Dev => ({ deviceId: p.deviceId, identity: p.identity });
const settled = async (env: Env) => {
  await sleep(40);
  await env.ctx.locks.drain();
  await sleep(20);
};
const keyChangeRotations = (env: Env, chatId: string) => env.rotations.filter((r) => r.chatId === chatId && r.reason === 'key-change').length;

describe('verified continuity chain', () => {
  it('keeps verified, creates no pendingChange / banner / keyChange, rotates once, stores linkTs + prior + moved', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const ts = Date.now() - 5000;
    const link = await moveLink(p.userId, asDev(p), nd, ts);
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [link as WireLink])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    const ct = ctx.contacts.get(p.userId)!;
    expect(ct.trust).toBe('verified');
    expect(ct.pendingChange).toBeUndefined();
    expect(ct.identityPub).toEqual(nd.identity.publicRaw);
    expect(ct.linkTs).toBe(ts);
    expect(ct.prior).toMatchObject({ deviceId: p.deviceId, identityPub: p.identity.publicRaw });
    expect(ct.prior!.until).toBeGreaterThan(Date.now() + 29 * DAY);
    expect(ct.prior!.until).toBeLessThanOrEqual(Date.now() + 30 * DAY + 5000);
    expect(ct.moved).toMatchObject({ kind: 'move' });
    expect(ct.moved!.noticed).toBeUndefined();
    expect(env.keyChanges).toEqual([]);
    expect(e.getChat(chatId)!.blockedBy).toEqual([]);
    expect(e.getChat(chatId)!.members.find((m) => m.userId === p.userId)).toMatchObject({ keyChanged: false, trust: 'verified' });
    expect(e.getChat(chatId)!.moved).toEqual({ userId: p.userId, kind: 'move', name: undefined, verified: true });
    expect(keyChangeRotations(env, chatId)).toBe(1);
    await e.stop();
  });

  it('is idempotent: the same announcement again changes nothing (no extra rotation, same record)', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const link = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
    const frame = state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [link])]);
    be.inject(frame);
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    const before = ctx.contacts.get(p.userId)!;
    be.inject(frame);
    be.inject(frame);
    await settled(env);
    expect(ctx.contacts.get(p.userId)).toBe(before);
    expect(keyChangeRotations(env, chatId)).toBe(1);
    await e.stop();
  });

  it('two shared chats announced back to back: one rotation per chat, not more', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const chat2 = await share(env, p, 'H');
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const links = [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink];
    const m = member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, links);
    be.inject(state(chatId, [m]));
    be.inject(state(chat2, [m]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId && ctx.members.get(chat2)!.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    expect(keyChangeRotations(env, chatId)).toBe(1);
    expect(keyChangeRotations(env, chat2)).toBe(1);
    expect(env.keyChanges).toEqual([]);
    expect(e.getChat(chat2)!.blockedBy).toEqual([]);
    await e.stop();
  });

  it('two evaluations of the same change racing (several chats): adopted once, the second is a no-op, never flagged', async () => {
    const env = await boot();
    const { e, be, chatId, ctx } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const chat2 = await share(env, p, 'H');
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const links = [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink];
    const mk = (cid: string): MemberRecord => ({ chatId: cid, userId: p.userId, deviceId: nd.deviceId, identityPub: nd.identity.publicRaw, role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false });
    await Promise.all([ctx.chatsvc.evaluateMember(chatId, mk(chatId), undefined, links), ctx.chatsvc.evaluateMember(chat2, mk(chat2), undefined, links)]);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.pendingChange).toBeUndefined();
    expect(ctx.contacts.get(p.userId)!.deviceId).toBe(nd.deviceId);
    expect(env.keyChanges).toEqual([]);
    expect(keyChangeRotations(env, chatId)).toBe(1);
    expect(keyChangeRotations(env, chat2)).toBe(1);
    await e.stop();
  });

  it('keeps every trust level (awaiting stays awaiting, unverified stays unverified), never raises it', async () => {
    for (const trust of ['awaiting', 'unverified', 'vouched'] as const) {
      const env = await boot();
      const { e, be, chatId, ctx, state } = env;
      const p = await addPeer(e, chatId, { trust });
      const nd = await newDev();
      await registerBundle(be, p.userId, nd);
      const l = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
      be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [l])]));
      await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
      await settled(env);
      expect(ctx.contacts.get(p.userId)!.trust).toBe(trust);
      expect(ctx.contacts.get(p.userId)!.pendingChange).toBeUndefined();
      await e.stop();
    }
  });

  it('a recovery chain is adopted and noticed as "recovery"; a chain of 3 moves is adopted', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const d1 = await newDev();
    const d2 = await newDev();
    const d3 = await newDev();
    await registerBundle(be, p.userId, d3);
    const t0 = Date.now() - 9000;
    const rk = await generateIdentity();
    const links = [await moveLink(p.userId, asDev(p), d1, t0), await moveLink(p.userId, d1, d2, t0 + 1000), await recoveryLink(p.userId, rk, asDev(p), d2, d3, t0 + 2000)] as WireLink[];
    be.inject(state(chatId, [member({ ...p, deviceId: d3.deviceId, identity: d3.identity }, links)]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === d3.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)).toMatchObject({ trust: 'verified', linkTs: t0 + 2000, moved: { kind: 'recovery' } });
    expect(e.getChat(chatId)!.moved?.kind).toBe('recovery');
    await e.stop();
  });

  it('a peer that already adopted the first move verifies the longer chain from its own pinned device', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const d1 = await newDev();
    const d2 = await newDev();
    await registerBundle(be, p.userId, d1);
    await registerBundle(be, p.userId, d2);
    const t0 = Date.now() - 9000;
    const l1 = (await moveLink(p.userId, asDev(p), d1, t0)) as WireLink;
    const l2 = (await moveLink(p.userId, d1, d2, t0 + 1000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: d1.deviceId, identity: d1.identity }, [l1])]));
    await until('first move', () => ctx.contacts.get(p.userId)!.deviceId === d1.deviceId);
    await settled(env);
    be.inject(state(chatId, [member({ ...p, deviceId: d2.deviceId, identity: d2.identity }, [l1, l2])]));
    await until('second move', () => ctx.contacts.get(p.userId)!.deviceId === d2.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)).toMatchObject({ trust: 'verified', linkTs: t0 + 1000 });
    expect(ctx.contacts.get(p.userId)!.pendingChange).toBeUndefined();
    expect(env.keyChanges).toEqual([]);
    await e.stop();
  });
});

describe('invalid chain: exactly the old blocking behaviour', () => {
  const cases: [string, (l: WireLink, p: PeerLike & { deviceId: string }) => Promise<WireLink[] | undefined>][] = [
    ['stripped (no links)', async () => undefined],
    ['empty list', async () => []],
    ['tampered signature', async (l) => [{ ...l, sig: toBase64Url(fromBase64Url(l.sig).map((b, i) => (i === 3 ? b ^ 1 : b))) }]],
    ['truncated link', async (l) => [{ ...l, link: toBase64Url(fromBase64Url(l.link).slice(0, 100)) }]],
    ['nine links', async (l) => Array.from({ length: 9 }, () => l)],
    ['link for another announced key', async (_l, p) => [(await moveLink(p.userId, { deviceId: p.deviceId, identity: p.identity as never }, await newDev(), Date.now() - 5000)) as WireLink]],
  ];
  for (const [name, mk] of cases) {
    it(name, async () => {
      const env = await boot();
      const { e, be, chatId, ctx, state } = env;
      const p = await addPeer(e, chatId, { trust: 'verified' });
      const nd = await newDev();
      await registerBundle(be, p.userId, nd);
      const good = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
      const links = await mk(good, p as never);
      be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, links)]));
      await until('flagged', () => ctx.contacts.get(p.userId)!.pendingChange);
      await settled(env);
      const ct = ctx.contacts.get(p.userId)!;
      expect(ct.deviceId).toBe(p.deviceId);
      expect(ct.trust).toBe('verified');
      expect(ct.pendingChange).toMatchObject({ deviceId: nd.deviceId });
      expect(ct.prior).toBeUndefined();
      expect(ct.moved).toBeUndefined();
      expect(ct.linkTs).toBeUndefined();
      expect(env.keyChanges).toEqual([p.userId]);
      expect(e.getChat(chatId)!.blockedBy).toEqual([p.userId]);
      expect(e.getChat(chatId)!.moved).toBeUndefined();
      expect(keyChangeRotations(env, chatId)).toBe(0);
      await e.stop();
    });
  }

  it('a replayed OLDER chain cannot downgrade linkTs or re-adopt an old key; a ts not above linkTs is refused', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const d1 = await newDev();
    const d2 = await newDev();
    await registerBundle(be, p.userId, d1);
    await registerBundle(be, p.userId, d2);
    const t0 = Date.now() - 9000;
    const l1 = (await moveLink(p.userId, asDev(p), d1, t0)) as WireLink;
    const l2 = (await moveLink(p.userId, d1, d2, t0 + 1000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: d2.deviceId, identity: d2.identity }, [l1, l2])]));
    await until('adopted both', () => ctx.contacts.get(p.userId)!.deviceId === d2.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.linkTs).toBe(t0 + 1000);
    // the server replays the older state: d1 announced with only l1
    be.inject(state(chatId, [member({ ...p, deviceId: d1.deviceId, identity: d1.identity }, [l1])]));
    await until('flagged', () => ctx.contacts.get(p.userId)!.pendingChange);
    const ct = ctx.contacts.get(p.userId)!;
    expect(ct.deviceId).toBe(d2.deviceId);
    expect(ct.linkTs).toBe(t0 + 1000);
    expect(e.getChat(chatId)!.blockedBy).toEqual([p.userId]);
    // linkTs itself: a fresh pin with linkTs above a (valid) chain's ts refuses it
    const q = await addPeer(e, chatId, { trust: 'verified' });
    const nq = await newDev();
    await registerBundle(be, q.userId, nq);
    await ctx.chatsvc.adoptKey(q.userId, q.deviceId, q.identity.publicRaw, { keepTrust: true, linkTs: Date.now() }); // sets linkTs = now
    be.inject(state(chatId, [member(p), member({ ...q, deviceId: nq.deviceId, identity: nq.identity }, [(await moveLink(q.userId, asDev(q), nq, Date.now() - 60_000)) as WireLink])]));
    await until('q flagged', () => ctx.contacts.get(q.userId)!.pendingChange);
    expect(ctx.contacts.get(q.userId)!.deviceId).toBe(q.deviceId);
    await e.stop();
  });

  it('manual acceptKeyChange still works and keeps linkTs but drops prior/moved, level unverified', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity })]));
    await until('flagged', () => ctx.contacts.get(p.userId)!.pendingChange);
    await ctx.apply([put('contacts', { ...ctx.contacts.get(p.userId)!, linkTs: 777 })]);
    ctx.contacts.set(p.userId, { ...ctx.contacts.get(p.userId)!, linkTs: 777 });
    await e.acceptKeyChange(p.userId);
    expect(ctx.contacts.get(p.userId)).toMatchObject({ deviceId: nd.deviceId, trust: 'unverified', linkTs: 777 });
    expect(ctx.contacts.get(p.userId)!.pendingChange).toBeUndefined();
    expect(ctx.contacts.get(p.userId)!.prior).toBeUndefined();
    expect(ctx.contacts.get(p.userId)!.moved).toBeUndefined();
    await e.stop();
  });
});

describe('old-device messages after a verified move (prior)', () => {
  it('accepted until prior.until, rejected after', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state, clock } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    await p.installChain();
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const link = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [link])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    // A message of the OLD device we had not pulled before the move.
    await ctx.msgs.ingest(chatId, [await p.seal('from the old device', 50)]);
    let msgs = (await e.loadLatest(chatId, 20)).messages;
    expect(msgs.find((m) => (m.body as { text?: string } | null)?.text === 'from the old device')).toMatchObject({ state: 'ok', senderUserId: p.userId });
    // After the window the old device is nobody.
    clock.offset = 31 * DAY;
    await ctx.msgs.ingest(chatId, [await p.seal('too late', 51)]);
    msgs = (await e.loadLatest(chatId, 20)).messages;
    expect(msgs.find((m) => (m.body as { text?: string } | null)?.text === 'too late')).toBeUndefined();
    expect(msgs.find((m) => m.seq === 51)?.state).not.toBe('ok');
    await e.stop();
  });

  it('a stranger device is not accepted just because some contact has a prior', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const link = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [link])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    expect(ctx.chatsvc.priorSender(chatId, p.deviceId, Date.now())?.userId).toBe(p.userId);
    expect(ctx.chatsvc.priorSender(chatId, newUuid(), Date.now())).toBeUndefined();
    expect(ctx.chatsvc.priorSender(chatId, nd.deviceId, Date.now())).toBeUndefined();
    await e.stop();
  });
});

describe('vouch through a chain', () => {
  async function ghostDev(be: FakeBackend, invitedBy: string) {
    const d = await newDev();
    const userId = newUuid();
    await registerBundle(be, userId, d);
    return { userId, d, fp: hex(await fingerprint(d.identity.publicRaw)), member: (dev: Dev, links?: WireLink[]) => ({ userId, deviceId: dev.deviceId, identityPub: b64(dev.identity.publicRaw), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false, invitedBy, ...(links ? { links } : {}) }) };
  }
  const vouchBody = (userId: string, deviceId: string, fp: string) => ({ v: 1 as const, t: 'member_add' as const, userId, deviceId, fp });

  it('the vouch for the old key is accepted once the move was verified; a wrong fp is still VOUCH_MISMATCH', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghostDev(be, b.userId);
    be.inject(state(chatId, [member(b), c.member(c.d)]));
    await until('announced', () => ctx.contacts.has(c.userId));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('awaiting');
    // C moves before B's vouch (made for the key C joined with) is processed.
    const nd = await newDev();
    await registerBundle(be, c.userId, nd);
    const link = (await moveLink(c.userId, c.d, nd, Date.now() - 5000)) as WireLink;
    be.inject(state(chatId, [member(b), c.member(nd, [link])]));
    await until('C adopted', () => ctx.contacts.get(c.userId)!.deviceId === nd.deviceId);
    await settled(env);
    expect(ctx.contacts.get(c.userId)!.trust).toBe('awaiting');
    // wrong fingerprint: still a mismatch
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouchBody(c.userId, c.d.deviceId, hex(new Uint8Array(32).fill(7))));
    expect(env.errors).toContain('VOUCH_MISMATCH');
    expect(ctx.contacts.get(c.userId)!.trust).toBe('rejected');
    await e.stop();
  });

  it('accepts the vouch for the pre-move key', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghostDev(be, b.userId);
    be.inject(state(chatId, [member(b), c.member(c.d)]));
    await until('announced', () => ctx.contacts.has(c.userId));
    const nd = await newDev();
    await registerBundle(be, c.userId, nd);
    const link = (await moveLink(c.userId, c.d, nd, Date.now() - 5000)) as WireLink;
    be.inject(state(chatId, [member(b), c.member(nd, [link])]));
    await until('C adopted', () => ctx.contacts.get(c.userId)!.deviceId === nd.deviceId);
    await settled(env);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouchBody(c.userId, c.d.deviceId, c.fp));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('vouched');
    expect(ctx.chatsvc.isChatTrusted(chatId, c.userId)).toBe(true);
    expect(env.errors).not.toContain('VOUCH_MISMATCH');
    await e.stop();
  });

  it('without a verified chain a moved key is a mismatch (no links)', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghostDev(be, b.userId);
    be.inject(state(chatId, [member(b), c.member(c.d)]));
    await until('announced', () => ctx.contacts.has(c.userId));
    const nd = await newDev();
    be.inject(state(chatId, [member(b), c.member(nd)])); // no links
    await until('flagged', () => ctx.contacts.get(c.userId)!.pendingChange);
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouchBody(c.userId, c.d.deviceId, c.fp));
    expect(ctx.contacts.get(c.userId)!.trust).not.toBe('vouched');
    expect(ctx.chatsvc.isChatTrusted(chatId, c.userId)).toBe(false);
    await e.stop();
  });

  it('after the prior window the old-key vouch no longer counts', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state, clock } = env;
    const b = await addPeer(e, chatId, { trust: 'verified' });
    const c = await ghostDev(be, b.userId);
    be.inject(state(chatId, [member(b), c.member(c.d)]));
    await until('announced', () => ctx.contacts.has(c.userId));
    const nd = await newDev();
    await registerBundle(be, c.userId, nd);
    be.inject(state(chatId, [member(b), c.member(nd, [(await moveLink(c.userId, c.d, nd, Date.now() - 5000)) as WireLink])]));
    await until('C adopted', () => ctx.contacts.get(c.userId)!.deviceId === nd.deviceId);
    await settled(env);
    clock.offset = 31 * DAY;
    await ctx.chatsvc.handleVouch(chatId, b.userId, vouchBody(c.userId, c.d.deviceId, c.fp));
    expect(ctx.contacts.get(c.userId)!.trust).toBe('rejected');
    await e.stop();
  });
});

describe('the notice state', () => {
  it('dismissMoved persists: gone from the summary, stays gone after reloading the state', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    expect(e.getChat(chatId)!.moved?.userId).toBe(p.userId);
    await e.dismissMoved(p.userId);
    expect(e.getChat(chatId)!.moved).toBeUndefined();
    expect(ctx.contacts.get(p.userId)!.moved).toMatchObject({ kind: 'move', noticed: true });
    await ctx.chatsvc.loadState();
    expect(e.getChat(chatId)!.moved).toBeUndefined();
    expect((await ctx.store.listContacts()).find((c) => c.userId === p.userId)!.moved?.noticed).toBe(true);
    await e.stop();
  });
});

describe('backend contract: the chat_state member exactly as the server emits it (docs/PROTOCOL.md section 14)', () => {
  it('decodes the JSON shape (kind/link/sig, base64url), adopts the Go-generated move and keeps trust', async () => {
    const C = V.continuity;
    const now = C.ts_ms + 60_000;
    const env = await boot(() => Math.max(Date.now(), now));
    const { e, chatId, ctx } = env;
    const userId = `${C.user_id_hex.slice(0, 8)}-${C.user_id_hex.slice(8, 12)}-${C.user_id_hex.slice(12, 16)}-${C.user_id_hex.slice(16, 20)}-${C.user_id_hex.slice(20)}`;
    const dev = (h: string) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    const oldDev = dev(C.old_device_id_hex);
    const newDevId = dev(C.new_device_id_hex);
    // the pinned contact: the old key of the vector
    const m: MemberRecord = { chatId, userId, deviceId: oldDev, identityPub: unhex(C.ik_old_pub_hex), role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    const contact = { userId, deviceId: oldDev, identityPub: unhex(C.ik_old_pub_hex), trust: 'verified' as const, firstSeenAt: 0 };
    await ctx.locks.run(chatId, async () => {
      const ch = ctx.chats.get(chatId)!;
      const next = { ...ch, trustedUsers: [...(ch.trustedUsers ?? []), userId] };
      await ctx.apply([put('members', m), put('contacts', contact), put('chats', next)]);
      ctx.members.get(chatId)!.set(userId, m);
      ctx.contacts.set(userId, contact);
      ctx.chats.set(chatId, next);
    });
    // hand-written, as the Go server marshals it: links omitted when empty, kind/link/sig (+ rka/rkaSig for recovery), unpadded base64url
    const wire = `{"t":"chat_state","chatId":"${chatId}","kind":"group","lastSeq":0,"joinedSeq":0,"members":[
      {"userId":"${env.be.userId}","deviceId":"${env.be.deviceId}","identityPub":"${b64(ctx.session.identityPub)}","role":"admin","joinedSeq":0,"deliveredSeq":0,"readSeq":0,"left":false},
      {"userId":"${userId}","deviceId":"${newDevId}","identityPub":"${toBase64Url(unhex(C.ik_new_pub_hex))}","role":"member","joinedSeq":0,"deliveredSeq":0,"readSeq":0,"left":false,
       "links":[{"kind":"move","link":"${toBase64Url(unhex(C.move.link_hex))}","sig":"${toBase64Url(unhex(C.move.sig_hex))}"}]}]}`;
    env.be.inject(JSON.parse(wire));
    await until('adopted', () => ctx.contacts.get(userId)!.deviceId === newDevId);
    await settled(env);
    expect(ctx.contacts.get(userId)).toMatchObject({ trust: 'verified', linkTs: C.ts_ms, moved: { kind: 'move' } });
    expect(ctx.contacts.get(userId)!.pendingChange).toBeUndefined();
    expect(env.keyChanges).toEqual([]);
    await e.stop();
  });
});

describe('F1: the old device only speaks up to the signed move time', () => {
  async function moved(trust: 'verified' | 'awaiting' | 'rejected' = 'verified') {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust });
    await p.installChain();
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const linkTs = Date.now() - 60_000;
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [(await moveLink(p.userId, asDev(p), nd, linkTs)) as WireLink])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    return { ...env, p, nd, linkTs };
  }
  const stateOf = async (e: Engine, chatId: string, seq: number) => (await e.loadLatest(chatId, 50)).messages.find((m) => m.seq === seq)?.state;

  it('server ts before / at the boundary is accepted, one ms after (linkTs + 10 min) is refused', async () => {
    const { e, ctx, chatId, p, linkTs } = await moved();
    const at = async (seq: number, ts: number) => ctx.msgs.ingest(chatId, [{ ...(await p.seal(`m${seq}`, seq)), ts }]);
    await at(60, linkTs - 1000);
    await at(61, linkTs + 10 * 60_000);
    await at(62, linkTs + 10 * 60_000 + 1);
    await at(63, linkTs + 3_600_000);
    expect(await stateOf(e, chatId, 60)).toBe('ok');
    expect(await stateOf(e, chatId, 61)).toBe('ok');
    expect(await stateOf(e, chatId, 62)).not.toBe('ok');
    expect(await stateOf(e, chatId, 63)).not.toBe('ok');
    await e.stop();
  });

  it('a refused message stays undecrypted (pending) and shows no body', async () => {
    const { e, ctx, chatId, p, linkTs } = await moved();
    await ctx.msgs.ingest(chatId, [{ ...(await p.seal('thief', 70)), ts: linkTs + 24 * 3_600_000 }]);
    const m = (await e.loadLatest(chatId, 50)).messages.find((x) => x.seq === 70);
    expect(m?.state).toBe('pending-decrypt');
    expect(m?.body ?? null).toBeNull();
    await e.stop();
  });

  it('a sender key (dm) from the old device is refused whatever its content; the same key from the new device is installed', async () => {
    const { e, ctx, chatId, p, nd, be } = await moved();
    const spk = ctx.session.spks[0]!;
    const mkWire = async (dev: Dev) => {
      const ch = SenderChain.create();
      const snap = ch.snapshot();
      return sealSkd({ senderIdentityKey: dev.identity.privateKey, chatId: uuidToBytes(chatId), senderDev: uuidToBytes(dev.deviceId), recipientDev: ctx.session.deviceIdBytes, recipientIkPub: ctx.session.identityPub, recipientSpkId: spk.keyId, recipientSpkPub: spk.pub, recipientSpkSig: spk.sig, skId: snap.skId, nStart: snap.n, ck: snap.ck });
    };
    void be;
    void ReceiverChain;
    const old = await mkWire(asDev(p));
    expect(await ctx.keys.handleDm({ t: 'dm', id: 1, from: p.deviceId, chatId, payload: b64(old) })).toBe('hold');
    const fresh = await mkWire(nd);
    expect(await ctx.keys.handleDm({ t: 'dm', id: 2, from: nd.deviceId, chatId, payload: b64(fresh) })).toBe('done'); // control: the crafted SKD is valid
    await e.stop();
  });
});

describe('F2: the rotation after an adoption survives a failure', () => {
  async function setup() {
    const env = await boot();
    const { e, be, chatId, ctx } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const chat2 = await share(env, p, 'H');
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const links = [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink];
    const m = member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, links);
    const frames = () => {
      be.inject(env.state(chatId, [m]));
      be.inject(env.state(chat2, [m]));
    };
    return { ...env, p, nd, chat2, frames, ctx };
  }

  it('rotateNow failing for the second chat: marker persisted with the pin, retry on the next hello rotates the rest, nobody twice', async () => {
    const env = await setup();
    const { e, ctx, chatId, chat2, p, frames } = env;
    const real = ctx.keys.rotateNow.bind(ctx.keys);
    let fail = true;
    const spy = vi.spyOn(ctx.keys, 'rotateNow').mockImplementation(async (cid, reason) => {
      if (fail && cid === chat2) throw new Error('crash');
      return real(cid, reason);
    });
    frames();
    await until('pinned', () => ctx.contacts.get(p.userId)?.deviceId === env.nd.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.rotateOwed).toEqual([chat2]); // chatId already rotated and removed
    expect(keyChangeRotations(env, chatId)).toBe(1);
    expect(keyChangeRotations(env, chat2)).toBe(0);
    // "restart": state reloaded from the store keeps the marker
    await ctx.chatsvc.loadState();
    expect(ctx.contacts.get(p.userId)!.rotateOwed).toEqual([chat2]);
    fail = false;
    frames(); // the next hello
    await until('finished', () => !ctx.contacts.get(p.userId)!.rotateOwed);
    await settled(env);
    expect(keyChangeRotations(env, chatId)).toBe(1);
    expect(keyChangeRotations(env, chat2)).toBe(1);
    frames();
    await settled(env);
    expect(keyChangeRotations(env, chat2)).toBe(1);
    spy.mockRestore();
    await e.stop();
  });

  it('ensureBundle throwing right after the pin: nothing lost, the rotations happen once on the next announcement', async () => {
    const env = await setup();
    const { e, ctx, chatId, chat2, p, frames } = env;
    const realEb = ctx.keys.ensureBundle.bind(ctx.keys);
    let failEb = true;
    const spy = vi.spyOn(ctx.keys, 'ensureBundle').mockImplementation(async (u, force) => {
      if (failEb && force) throw new Error('boom'); // the forced fetch inside the adoption
      return realEb(u, force);
    });
    frames();
    await until('pinned', () => ctx.contacts.get(p.userId)?.deviceId === env.nd.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.rotateOwed?.sort()).toEqual([chatId, chat2].sort());
    expect(env.rotations.filter((r) => r.reason === 'key-change')).toEqual([]);
    failEb = false;
    frames();
    await until('finished', () => !ctx.contacts.get(p.userId)!.rotateOwed);
    await settled(env);
    expect(keyChangeRotations(env, chatId)).toBe(1);
    expect(keyChangeRotations(env, chat2)).toBe(1);
    spy.mockRestore();
    await e.stop();
  });

  it('a manual acceptKeyChange writes the same marker and clears it when done', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity })]));
    await until('flagged', () => ctx.contacts.get(p.userId)!.pendingChange);
    await e.acceptKeyChange(p.userId);
    expect(ctx.contacts.get(p.userId)!.rotateOwed).toBeUndefined();
    expect(keyChangeRotations(env, chatId)).toBe(1);
    await e.stop();
  });
});

describe('F4/F5: notice wording, rejected contacts, more than 8 links, second move', () => {
  it('moved.wasVerified only when the contact was verified before; summary carries it', async () => {
    for (const [trust, expected] of [['verified', true], ['awaiting', false], ['unverified', false], ['vouched', false]] as const) {
      const env = await boot();
      const { e, be, chatId, ctx, state } = env;
      const p = await addPeer(e, chatId, { trust });
      const nd = await newDev();
      await registerBundle(be, p.userId, nd);
      be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink])]));
      await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
      await settled(env);
      expect(!!ctx.contacts.get(p.userId)!.moved!.wasVerified).toBe(expected);
      expect(e.getChat(chatId)!.moved!.verified).toBe(expected);
      await e.stop();
    }
  });

  it('a rejected contact adopting through a chain stays rejected (nothing is raised)', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'rejected' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [(await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink])]));
    await until('adopted', () => ctx.contacts.get(p.userId)!.deviceId === nd.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.trust).toBe('rejected');
    expect(ctx.contacts.get(p.userId)!.moved!.wasVerified).toBeUndefined();
    await e.stop();
  });

  it('more than 8 links: the engine refuses before verifying (verifier not called), old flow', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    const nd = await newDev();
    await registerBundle(be, p.userId, nd);
    const good = (await moveLink(p.userId, asDev(p), nd, Date.now() - 5000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: nd.deviceId, identity: nd.identity }, [...Array.from({ length: 8 }, () => good), good])]));
    await until('flagged', () => ctx.contacts.get(p.userId)!.pendingChange);
    expect(ctx.contacts.get(p.userId)!.deviceId).toBe(p.deviceId);
    expect(env.keyChanges).toEqual([p.userId]);
    await e.stop();
  });

  it('a second move replaces prior: the earlier device no longer verifies (documented limit)', async () => {
    const env = await boot();
    const { e, be, chatId, ctx, state } = env;
    const p = await addPeer(e, chatId, { trust: 'verified' });
    await p.installChain();
    const d1 = await newDev();
    const d2 = await newDev();
    await registerBundle(be, p.userId, d1);
    await registerBundle(be, p.userId, d2);
    const t0 = Date.now() - 9000;
    const l1 = (await moveLink(p.userId, asDev(p), d1, t0)) as WireLink;
    const l2 = (await moveLink(p.userId, d1, d2, t0 + 1000)) as WireLink;
    be.inject(state(chatId, [member({ ...p, deviceId: d1.deviceId, identity: d1.identity }, [l1])]));
    await until('first', () => ctx.contacts.get(p.userId)!.deviceId === d1.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.prior!.deviceId).toBe(p.deviceId);
    be.inject(state(chatId, [member({ ...p, deviceId: d2.deviceId, identity: d2.identity }, [l1, l2])]));
    await until('second', () => ctx.contacts.get(p.userId)!.deviceId === d2.deviceId);
    await settled(env);
    expect(ctx.contacts.get(p.userId)!.prior!.deviceId).toBe(d1.deviceId);
    expect(ctx.chatsvc.priorSender(chatId, p.deviceId, t0)).toBeUndefined();
    await e.stop();
  });
});
