// @vitest-environment node
/** Profile sync (profsync.ts): eager light/heavy split, lazy triggers, crash-safe markers, trickle pacing, covered skip, blocked chats, receiver ordering, join merge. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { encodeInvite, createSignedPrekey, generateIdentity, fingerprint } from '../crypto';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import type { ChatRecord, OutboxRecord } from '../store/types';
import { Engine } from './engine';
import type { ProfileBody } from './body';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { b64, hex, newUuid } from './util';
import { TestTimers } from './test-timers.test-util';

vi.setConfig({ testTimeout: 60_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
const fakeJpeg = (tag: string): string => btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, ...[...tag].map((c) => c.charCodeAt(0)), 0xff, 0xd9));
const PHOTO = fakeJpeg('profsync-photo-' + 'x'.repeat(3000)); // a few KB: a heavy row is clearly bigger than a light one

interface World {
  e: Engine;
  be: FakeBackend;
  store: MemoryStore;
  timers: TestTimers;
  chats: string[];
  peers: Awaited<ReturnType<typeof addPeer>>[];
  restart(): Promise<Engine>;
}
const ctxOf = (e: Engine) => e.internals.ctx;

/** `n` direct chats; chat i has lastActivityTs 1000 + i (higher index = more recent). */
async function boot(n: number, o: { baseline?: boolean; store?: MemoryStore; be?: FakeBackend; timers?: TestTimers } = {}): Promise<World> {
  const be = o.be ?? new FakeBackend();
  const store = o.store ?? new MemoryStore();
  const timers = o.timers ?? new TestTimers();
  const mk = (): Promise<Engine> => Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30, lockIterations: 1000, minIterations: 1000, timers, now: timers.now });
  let e = await mk();
  await e.onboard({ setupToken: 't' });
  const chats: string[] = [];
  const peers: World['peers'] = [];
  for (let i = 0; i < n; i++) {
    const id = await e.createChat('direct');
    peers.push(await addPeer(e, id));
    const next = { ...ctxOf(e).chats.get(id)!, lastActivityTs: 1000 + i };
    await ctxOf(e).apply([put('chats', next)]);
    ctxOf(e).chats.set(id, next);
    chats.push(id);
  }
  await e.start();
  await until('online', () => e.connectionState === 'connected' && ctxOf(e).msgs.ready());
  const w: World = {
    get e() {
      return e;
    },
    be,
    store,
    timers,
    chats,
    peers,
    restart: async () => {
      await e.stop();
      e = await mk();
      await e.start();
      await until('online again', () => e.connectionState === 'connected' && ctxOf(e).msgs.ready());
      return e;
    },
  } as World;
  if (o.baseline !== false) {
    await e.setProfile({ name: 'Me' }); // every chat is current on the name (rev 2, avatarRev 1)
    await drained(w);
  }
  return w;
}

const outboxOf = (e: Engine): OutboxRecord[] => [...ctxOf(e).outbox.values()];
const drained = (w: World) => until('outbox drained', () => outboxOf(w.e).length === 0);
const profileRows = (e: Engine): { chatId: string; ordinal: number; body: ProfileBody }[] =>
  outboxOf(e)
    .filter((o) => o.body.t === 'profile')
    .map((o) => ({ chatId: o.chatId, ordinal: o.ordinal, body: o.body as ProfileBody }));
/** Profile bodies delivered so far (stored outgoing messages) plus those still queued, per chat. */
async function allProfiles(e: Engine): Promise<{ chatId: string; body: ProfileBody }[]> {
  const out: { chatId: string; body: ProfileBody }[] = profileRows(e).map((r) => ({ chatId: r.chatId, body: r.body }));
  for (const id of ctxOf(e).chats.keys()) for (const m of await ctxOf(e).store.queryMessages(id, { limit: 500, order: 'asc' })) if (m.outgoing && m.body?.t === 'profile') out.push({ chatId: id, body: m.body as ProfileBody });
  return out;
}
const heavyCount = async (e: Engine, photo = PHOTO) => (await allProfiles(e)).filter((r) => r.body.avatar === photo).length;
const marker = (e: Engine, chatId: string) => ctxOf(e).chats.get(chatId)!.profSent;
const size = (b: ProfileBody) => JSON.stringify(b).length;

describe('T1 eager fan-out: light to all, heavy to the 10 most recently active (+ the open chat)', () => {
  it.each([{ open: false }, { open: true }])('30 chats, new photo (open chat: $open)', async ({ open }) => {
    const w = await boot(30);
    w.be.holdAcks = true;
    const openIdx = 3; // an old chat
    if (open) w.e.setOpenChat(w.chats[openIdx]!);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    const rows = profileRows(w.e);
    expect(rows.length).toBe(30); // exactly one profile item per chat
    expect(new Set(rows.map((r) => r.chatId)).size).toBe(30);
    const heavy = rows.filter((r) => r.body.avatar === PHOTO).map((r) => r.chatId);
    const expected = w.chats.slice(20); // indexes 20..29 are the 10 most recent
    if (open) expected.push(w.chats[openIdx]!);
    expect(new Set(heavy)).toEqual(new Set(expected));
    expect(heavy.length).toBe(open ? 11 : 10);
    for (const r of rows.filter((x) => !expected.includes(x.chatId))) {
      expect('avatar' in r.body, 'light rows carry no avatar key').toBe(false);
      expect(size(r.body)).toBeLessThan(1024);
    }
    // markers: heavy chats are current on the photo (rev 3, avatarRev 2); light ones keep the old photo revision
    for (const id of w.chats) expect(marker(w.e, id)).toEqual(expected.includes(id) ? { rev: 3, avatarRev: 2 } : { rev: 3, avatarRev: 1 });
    await w.e.stop();
  });
});

describe('T2 name-only change', () => {
  it('every chat gets a light item under 1 KB; the photo revision markers do not move', async () => {
    const w = await boot(30);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    const before = w.chats.map((id) => marker(w.e, id)!.avatarRev);
    w.be.holdAcks = true;
    await w.e.setProfile({ name: 'Me Renamed' });
    const rows = profileRows(w.e);
    expect(rows.length).toBe(30);
    for (const r of rows) {
      expect(r.body).toEqual({ v: 1, t: 'profile', name: 'Me Renamed' });
      expect(size(r.body)).toBeLessThan(1024);
    }
    expect(w.chats.map((id) => marker(w.e, id)!.avatarRev)).toEqual(before);
    expect(w.chats.every((id) => marker(w.e, id)!.rev === 4)).toBe(true);
    await w.e.stop();
  });

  it('re-saving the same profile announces the name again (light only, no photo)', async () => {
    const w = await boot(5);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    w.be.holdAcks = true;
    await w.e.setProfile({ name: 'Me' });
    const rows = profileRows(w.e);
    expect(rows.length).toBe(5);
    for (const r of rows) expect(r.body).toEqual({ v: 1, t: 'profile', name: 'Me' });
    await w.e.stop();
  });
});

describe('T3 the owner writes in a chat that is behind', () => {
  it('the profile is queued FIRST (lower ordinal than the text); a second text adds no profile', async () => {
    const w = await boot(30);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    const behind = w.chats[5]!;
    expect(marker(w.e, behind)).toEqual({ rev: 3, avatarRev: 1 });
    w.be.holdAcks = true;
    await w.e.sendText(behind, 'one');
    const items = ctxOf(w.e).outbox.chatItems(behind);
    const prof = items.filter((o) => o.body.t === 'profile');
    const text = items.find((o) => o.body.t === 'text')!;
    expect(prof.length).toBe(1);
    expect((prof[0]!.body as ProfileBody).avatar).toBe(PHOTO);
    expect(prof[0]!.ordinal).toBeLessThan(text.ordinal);
    expect(marker(w.e, behind)).toEqual({ rev: 3, avatarRev: 2 });
    await w.e.sendText(behind, 'two');
    expect(ctxOf(w.e).outbox.chatItems(behind).filter((o) => o.body.t === 'profile').length).toBe(1);
    await w.e.stop();
  });

  it('opening a chat that is behind queues the photo once', async () => {
    const w = await boot(30);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    w.be.holdAcks = true;
    w.e.setOpenChat(w.chats[7]!);
    await until('heavy queued', () => profileRows(w.e).some((r) => r.chatId === w.chats[7] && r.body.avatar === PHOTO));
    w.e.setOpenChat(w.chats[7]!);
    await sleep(30);
    expect(profileRows(w.e).filter((r) => r.chatId === w.chats[7]).length).toBe(1);
    await w.e.stop();
  });

  it('a presence "online" frame of the direct peer queues the photo', async () => {
    const w = await boot(30);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    w.be.holdAcks = true;
    w.be.inject({ t: 'presence', userId: w.peers[4]!.userId, online: true, lastSeenAt: null } as never);
    await until('heavy queued', () => profileRows(w.e).some((r) => r.chatId === w.chats[4] && r.body.avatar === PHOTO));
    expect(profileRows(w.e).length).toBe(1);
    await w.e.stop();
  });

  it('an incoming batch in a chat that is behind queues the photo', async () => {
    const w = await boot(30);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    w.be.holdAcks = true;
    const id = w.chats[6]!;
    await w.peers[6]!.installChain();
    await ctxOf(w.e).msgs.ingest(id, [await w.peers[6]!.seal('hello', 50)]);
    await until('heavy queued', () => profileRows(w.e).some((r) => r.chatId === id && r.body.avatar === PHOTO));
    await w.e.stop();
  });
});

describe('T4 crash safety of the markers', () => {
  it('a store fault in the middle of the fan-out + a restart: a marker is current exactly when a profile row exists; resuming sends one to the chat that missed it', async () => {
    const store = new MemoryStore();
    const w = await boot(12, { store, baseline: false });
    w.be.holdAcks = true; // rows stay in the outbox (durable) and are visible
    // the 5th profile row of the fan-out fails to commit
    const ctx = ctxOf(w.e);
    const orig = ctx.applyActive;
    let n = 0;
    ctx.applyActive = async (ops) => {
      if (ops.some((o) => o.op === 'put' && o.table === 'outbox' && (o.value as OutboxRecord).chatId !== undefined) && ++n === 5) throw new Error('disk full');
      return orig(ops);
    };
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    ctx.applyActive = orig;
    const e2 = await w.restart(); // reload from the store
    const rowsOf = async (id: string) => (await allProfiles(e2)).filter((r) => r.chatId === id).length;
    let missing = 0;
    for (const id of w.chats) {
      const current = (marker(e2, id)?.rev ?? 1) >= 2;
      const rows = await rowsOf(id);
      expect(current, `marker vs rows in ${id}`).toBe(rows > 0);
      if (!current) missing++;
    }
    expect(missing).toBe(1);
    // resume: the lazy trigger (opening each chat) queues exactly the missing one
    for (const id of w.chats) {
      if ((marker(e2, id)?.avatarRev ?? 1) < 2 && (marker(e2, id)?.rev ?? 1) >= 2) continue; // a light-only chat is legitimately behind on the photo: not this test's subject
      e2.setOpenChat(null);
      e2.setOpenChat(id);
    }
    await until('resumed', () => w.chats.every((id) => (marker(e2, id)?.rev ?? 1) >= 2));
    await e2.internals.ctx.locks.drain();
    for (const id of w.chats) expect(await rowsOf(id), `one profile row in ${id} ${JSON.stringify((await allProfiles(e2)).filter((r) => r.chatId === id).map((r) => r.body.avatar?.length))}`).toBe(1);
    await e2.stop();
  });
});

describe('T4b a profile row that fails for good', () => {
  it('resets that chat\'s marker to {0,0} (same write as the failure), is reported, and the next trigger queues the profile again', async () => {
    const w = await boot(4);
    const errors: string[] = [];
    w.e.events.on('error', (p) => errors.push(p.code));
    const target = w.chats[3]!; // the most recent chat: its profile row is the first frame out
    w.be.failNext = 'bad_request';
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await until('row failed', () => outboxOf(w.e).some((o) => o.chatId === target && o.state === 'failed'));
    expect(marker(w.e, target)).toEqual({ rev: 0, avatarRev: 0 });
    expect(errors).toContain('PROFILE_REJECTED');
    // durable: the failed row and the reset marker were written together
    expect((await ctxOf(w.e).store.listChats()).find((c) => c.chatId === target)!.profSent).toEqual({ rev: 0, avatarRev: 0 });
    w.e.setOpenChat(target);
    await until('queued again', () => marker(w.e, target)!.rev === 3);
    await until('delivered again', async () => (await ctxOf(w.e).store.queryMessages(target, { limit: 50, order: 'asc' })).some((m) => m.outgoing && m.body?.t === 'profile' && m.body.avatar === PHOTO));
    expect(marker(w.e, target)).toEqual({ rev: 3, avatarRev: 2 });
    await w.e.stop();
  });
});

describe('T5 trickle', () => {
  it('one heavy send per 10 s after `sent`, never two outstanding, rate_limited pauses it for 5 minutes', async () => {
    const w = await boot(25);
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    expect(await heavyCount(w.e)).toBe(10);
    const t = w.timers;
    const behindOrder = w.chats.slice(0, 15).reverse(); // most recently active first
    // the first tick (3 s after the fan-out)
    await t.advance(3000);
    await until('heavy 11', async () => (await heavyCount(w.e)) === 11);
    expect(marker(w.e, behindOrder[0]!)!.avatarRev).toBe(2);
    await until('next step armed after sent', () => t.held.length === 1);
    await t.advance(9_999);
    expect(await heavyCount(w.e)).toBe(11); // not before 10 s after `sent`
    await t.advance(1);
    await until('heavy 12', async () => (await heavyCount(w.e)) === 12);
    expect(marker(w.e, behindOrder[1]!)!.avatarRev).toBe(2);
    await until('armed', () => t.held.length === 1);

    // never two outstanding: the ack is held, the clock runs far ahead, a direct tick() finds the item still queued
    w.be.holdAcks = true;
    await t.advance(10_000);
    await until('outstanding queued', () => outboxOf(w.e).filter((o) => o.body.t === 'profile').length === 1);
    await t.advance(120_000);
    await ctxOf(w.e).profsync.tick();
    expect(outboxOf(w.e).filter((o) => o.body.t === 'profile').length).toBe(1);

    // rate_limited on the next trickle item: paused for 5 minutes (the item itself is retried by the flush loop)
    w.be.releaseAcks();
    await until('sent, armed', () => outboxOf(w.e).length === 0 && t.held.length === 1);
    const delivered = await heavyCount(w.e);
    w.be.failNext = 'rate_limited';
    await t.advance(10_000);
    await until('item delivered after its own retry', async () => (await heavyCount(w.e)) === delivered + 1 && outboxOf(w.e).length === 0);
    await until('armed', () => t.held.length === 1);
    await t.advance(10_000); // past the normal gap
    await until('re-armed for the pause', () => t.held.length === 1);
    await t.advance(5 * 60_000 - 10_000 - 5_000); // inside the pause
    expect(await heavyCount(w.e)).toBe(delivered + 1);
    await t.advance(10_000); // pause over
    await until('trickle resumes', async () => (await heavyCount(w.e)) === delivered + 2);
    await w.e.stop();
  });
});

/** A user `peer` (already a member of `fromChat`) also becomes a trusted member of `toChat`. */
async function shareMember(e: Engine, peer: Awaited<ReturnType<typeof addPeer>>, fromChat: string, toChat: string): Promise<void> {
  const ctx = ctxOf(e);
  const m = { ...ctx.members.get(fromChat)!.get(peer.userId)!, chatId: toChat };
  await ctx.apply([put('members', m)]);
  ctx.members.get(toChat)!.set(peer.userId, m);
  await ctx.locks.run(toChat, async () => {
    const chat = ctx.chats.get(toChat)!;
    const next = { ...chat, trustedUsers: [...(chat.trustedUsers ?? []), peer.userId] };
    await ctx.apply([put('chats', next)]);
    ctx.chats.set(toChat, next);
  });
}

describe('T6 covered skip', () => {
  it('a user who already got the photo in a group is not sent it again in the direct chat', async () => {
    const w = await boot(0);
    const e = w.e;
    const ctx = ctxOf(e);
    const group = await e.createChat('group', 'G');
    const p1 = await addPeer(e, group);
    const fillers: string[] = [];
    for (let i = 0; i < 9; i++) {
      const id = await e.createChat('direct');
      await addPeer(e, id);
      fillers.push(id);
    }
    const direct = await e.createChat('direct');
    await shareMember(e, p1, group, direct);
    const act = async (id: string, ts: number) => {
      const next = { ...ctx.chats.get(id)!, lastActivityTs: ts };
      await ctx.apply([put('chats', next)]);
      ctx.chats.set(id, next);
    };
    await act(group, 5000);
    for (const [i, id] of fillers.entries()) await act(id, 3000 + i);
    await act(direct, 100); // the 11th: not in the eager top 10
    await e.setProfile({ name: 'Me' });
    await drained(w);
    await e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    expect(marker(e, direct)).toEqual({ rev: 4, avatarRev: 1 }); // light only so far
    expect(marker(e, group)).toEqual({ rev: 4, avatarRev: 2 });
    expect(await heavyCount(e)).toBe(10);
    await w.timers.advance(3000); // trickle tick
    await until('direct chat marked', () => marker(e, direct)!.avatarRev === 2);
    expect(await heavyCount(e)).toBe(10); // no photo went into the direct chat
    expect((await allProfiles(e)).filter((r) => r.chatId === direct && r.body.avatar === PHOTO).length).toBe(0);
    await e.stop();
  });
});

describe('T7 a blocked chat (unaccepted key change)', () => {
  it('keeps its marker and queues nothing; after acceptKeyChange a trigger sends', async () => {
    const w = await boot(12);
    const e = w.e;
    const ctx = ctxOf(e);
    const target = w.chats[11]!; // the most recent: would get a heavy eager send
    const peer = w.peers[11]!;
    // the peer announces a NEW key (same user, new device): sending into the chat is blocked until accepted
    const scratch = await e.createChat('direct');
    const fresh = await addPeer(e, scratch);
    w.be.bundles.set(fresh.deviceId, { ...fresh.bundle, userId: peer.userId });
    const ct = ctx.contacts.get(peer.userId)!;
    const blocked = { ...ct, pendingChange: { identityPub: fresh.identity.publicRaw, deviceId: fresh.deviceId, detectedAt: 1 } };
    await ctx.apply([put('contacts', blocked)]);
    ctx.contacts.set(peer.userId, blocked);
    const errors: string[] = [];
    e.events.on('error', (p) => errors.push(p.code));
    w.be.holdAcks = true;
    await e.setProfile({ name: 'Me', avatar: PHOTO });
    expect(profileRows(e).filter((r) => r.chatId === target).length).toBe(0);
    expect(marker(e, target)).toEqual({ rev: 2, avatarRev: 1 }); // untouched
    e.setOpenChat(target); // a trigger while blocked: still nothing, and no error noise
    await sleep(30);
    expect(profileRows(e).filter((r) => r.chatId === target).length).toBe(0);
    expect(errors).not.toContain('KEY_CHANGE_BLOCKED');
    await e.acceptKeyChange(peer.userId);
    e.setOpenChat(null);
    e.setOpenChat(target);
    await until('profile queued after accept', () => profileRows(e).some((r) => r.chatId === target && r.body.avatar === PHOTO));
    expect(marker(e, target)).toEqual({ rev: 3, avatarRev: 2 });
    await e.stop();
  });
});

describe('T8 receiver: newest profile wins by server time', () => {
  it('an older profile processed after a newer one changes nothing', async () => {
    const w = await boot(1, { baseline: false });
    const id = w.chats[0]!;
    const peer = w.peers[0]!;
    await peer.installChain();
    const A2 = fakeJpeg('newer');
    const A1 = fakeJpeg('older');
    const newer = await peer.seal({ v: 1, t: 'profile', name: 'Newer', avatar: A2 }, 1);
    const older = await peer.seal({ v: 1, t: 'profile', name: 'Older', avatar: A1 }, 2);
    newer.ts = 2000;
    older.ts = 1000; // processed second (higher seq) but sent earlier
    await ctxOf(w.e).msgs.ingest(id, [newer, older]);
    await until('applied', () => ctxOf(w.e).contacts.get(peer.userId)!.name === 'Newer');
    await sleep(30);
    const ct = ctxOf(w.e).contacts.get(peer.userId)!;
    expect(ct.name).toBe('Newer');
    expect(ct.avatar).toBe(A2);
    expect(ct.profileTs).toBe(2000);
    expect(ct.avatarKey).toBeTruthy();
    // a newer one still applies
    const latest = await peer.seal({ v: 1, t: 'profile', name: 'Latest' }, 3);
    latest.ts = 3000;
    await ctxOf(w.e).msgs.ingest(id, [latest]);
    await until('latest', () => ctxOf(w.e).contacts.get(peer.userId)!.name === 'Latest');
    expect(ctxOf(w.e).contacts.get(peer.userId)!.avatar).toBe(A2);
    await w.e.stop();
  });
});

describe('T8b receiver: an implausible server time cannot freeze a contact\'s profile', () => {
  it('a profile stamped far in the future does not pin profileTs, so later honest profiles still apply', async () => {
    const w = await boot(1, { baseline: false });
    const id = w.chats[0]!;
    const peer = w.peers[0]!;
    await peer.installChain();
    const future = await peer.seal({ v: 1, t: 'profile', name: 'FromTheFuture' }, 1);
    future.ts = Date.now() + 365 * 86_400_000; // a year ahead of our clock
    await ctxOf(w.e).msgs.ingest(id, [future]);
    await until('future-stamped body applied (the body itself is fine)', () => ctxOf(w.e).contacts.get(peer.userId)!.name === 'FromTheFuture');
    expect(ctxOf(w.e).contacts.get(peer.userId)!.profileTs).toBeUndefined(); // not pinned
    const honest = await peer.seal({ v: 1, t: 'profile', name: 'Honest' }, 2);
    honest.ts = Date.now();
    await ctxOf(w.e).msgs.ingest(id, [honest]);
    await until('honest profile still applies', () => ctxOf(w.e).contacts.get(peer.userId)!.name === 'Honest');
    expect(ctxOf(w.e).contacts.get(peer.userId)!.profileTs).toBe(honest.ts);
    // a non-finite stamp is ignored too
    const nan = await peer.seal({ v: 1, t: 'profile', name: 'NaN' }, 3);
    nan.ts = Number.NaN;
    await ctxOf(w.e).msgs.ingest(id, [nan]);
    await until('NaN-stamped body applied without touching profileTs', () => ctxOf(w.e).contacts.get(peer.userId)!.name === 'NaN');
    expect(ctxOf(w.e).contacts.get(peer.userId)!.profileTs).toBe(honest.ts);
    await w.e.stop();
  });
});

describe('T9 joining a second chat from the same inviter', () => {
  it('keeps the contact (name, photo, firstSeenAt, keys); a different key still replaces it', async () => {
    const w = await boot(1, { baseline: false });
    const e = w.e;
    const ctx = ctxOf(e);
    const known = w.peers[0]!;
    const A = fakeJpeg('inviter');
    const first = { ...ctx.contacts.get(known.userId)!, name: 'Inviter', avatar: A, avatarKey: 'k1', profileTs: 77, firstSeenAt: 5 };
    await ctx.apply([put('contacts', first)]);
    ctx.contacts.set(known.userId, first);

    const join = async (inviter: { userId: string; deviceId: string; identityPub: Uint8Array; bundle: { spk: { keyId: number; pub: string; sig: string } } }): Promise<void> => {
      const chatId = newUuid();
      const info = { id: 'x', kind: 'chat' as const, chatId, createdBy: inviter.userId, expiresAt: Date.now() + 1e6, maxUses: 1, uses: 0, inviter: { userId: inviter.userId, deviceId: inviter.deviceId, identityPub: b64(inviter.identityPub), spk: inviter.bundle.spk } };
      const self = { userId: ctx.session.userId, deviceId: ctx.session.deviceId, identityPub: b64(ctx.session.identityPub), role: 'member' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
      const other = { userId: inviter.userId, deviceId: inviter.deviceId, identityPub: b64(inviter.identityPub), role: 'admin' as const, joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
      ctx.api.joinInvite = async () => ({ chat: { chatId, kind: 'direct', lastSeq: 0, joinedSeq: 0, members: [self, other] }, inviter: info.inviter }) as never;
      const code = encodeInvite({ inviteId: crypto.getRandomValues(new Uint8Array(16)), secret: crypto.getRandomValues(new Uint8Array(16)), fpPrefix: new Uint8Array(16) });
      await ctx.chatsvc.joinWithInvite(code, { info } as never);
    };

    await join({ userId: known.userId, deviceId: known.deviceId, identityPub: known.identity.publicRaw, bundle: known.bundle });
    const after = ctx.contacts.get(known.userId)!;
    expect(after.name).toBe('Inviter');
    expect(after.avatar).toBe(A);
    expect(after.avatarKey).toBe('k1');
    expect(after.profileTs).toBe(77);
    expect(after.firstSeenAt).toBe(5);
    expect(after.trust).toBe('verified');
    expect(after.spk).toBeTruthy();

    // a DIFFERENT key for the same user is not merged: the invite-verified record replaces it, as before
    const id2 = await generateIdentity(false);
    const dev2 = newUuid();
    const spk2 = await createSignedPrekey(id2, new Uint8Array(16).map((_, i) => parseInt(dev2.replace(/-/g, '').slice(i * 2, i * 2 + 2), 16)), 1, false);
    await join({ userId: known.userId, deviceId: dev2, identityPub: id2.publicRaw, bundle: { spk: { keyId: 1, pub: b64(spk2.publicRaw), sig: b64(spk2.signature) } } });
    const replaced = ctx.contacts.get(known.userId)!;
    expect(replaced.deviceId).toBe(dev2);
    expect(replaced.name).toBeUndefined();
    void fingerprint;
    void hex;
    await e.stop();
  });
});

describe('profile data model', () => {
  it('chat markers and the contact hash survive a store round trip; a legacy chat without a marker reads as {1,1} (no resend after an upgrade)', async () => {
    const store = new MemoryStore();
    const w = await boot(3, { store });
    await w.e.setProfile({ name: 'Me', avatar: PHOTO });
    await drained(w);
    const before = w.chats.map((id) => marker(w.e, id));
    expect(before.every((m) => m && m.rev === 3)).toBe(true);
    const e2 = await w.restart();
    expect(w.chats.map((id) => marker(e2, id))).toEqual(before);
    // strip the markers (a record written before this feature) and the setting's counters: nothing is queued
    for (const id of w.chats) {
      const { profSent: _p, ...legacy } = ctxOf(e2).chats.get(id)! as ChatRecord;
      void _p;
      await ctxOf(e2).apply([put('chats', legacy as ChatRecord)]);
      ctxOf(e2).chats.set(id, legacy as ChatRecord);
    }
    await ctxOf(e2).apply([{ op: 'put', table: 'settings', value: { key: 'profile', value: { name: 'Me', avatar: PHOTO } } }]);
    ctxOf(e2).profsync.reset();
    e2.setOpenChat(w.chats[0]!);
    await ctxOf(e2).profsync.fanOut();
    await sleep(30);
    expect(outboxOf(e2).filter((o) => o.body.t === 'profile').length).toBe(0);
    await e2.stop();
  });
});
