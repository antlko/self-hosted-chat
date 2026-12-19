// @vitest-environment node
/** Profile background (ADR-016, PROTOCOL.md 5c): strict wire decode, id tables in step with the features, receiving, sealed storage, sending (opt-in, retraction, rev). */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { MemoryStore } from '../store/memory';
import { put } from '../store/types';
import type { OutboxRecord } from '../store/types';
import { PALETTE } from '../features/colors/palette';
import { PRESETS } from '../features/wallpaper/model';
import { leaks } from './atrest.test-util';
import { generateIdentity } from '../crypto';
import { decodeBody, encodeBody, type ProfileBody } from './body';
import { buildPackage, toJson } from './move/package';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { LEGACY_SEASON_BG_IDS, PROFILE_BG_IDS, SEASON_BG_IDS, canonSeasonBg, decodeProfileBg, isKnownProfileBg, isSeasonBg, seasonOf } from './profilebg';
import { enc } from './text';
import { TestTimers } from './test-timers.test-util';

vi.setConfig({ testTimeout: 60_000 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
const dec = (o: unknown) => decodeBody(enc.encode(typeof o === 'string' ? o : JSON.stringify(o)));
const ctxOf = (e: Engine) => e.internals.ctx;

describe('id table', () => {
  it('is exactly the wallpaper presets plus c-<palette id> plus the four v1.12.0 pf-<season> ids plus the twelve pf-<season>-<n> ids, each at most 16 characters, no duplicates', () => {
    expect([...PROFILE_BG_IDS].sort()).toEqual([...PRESETS.map((p) => p.id), ...PALETTE.map((p) => `c-${p.id}`), ...LEGACY_SEASON_BG_IDS, ...SEASON_BG_IDS].sort());
    expect(LEGACY_SEASON_BG_IDS).toEqual(['pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer']);
    expect(SEASON_BG_IDS).toEqual([
      'pf-autumn-1', 'pf-autumn-2', 'pf-autumn-3', 'pf-winter-1', 'pf-winter-2', 'pf-winter-3',
      'pf-spring-1', 'pf-spring-2', 'pf-spring-3', 'pf-summer-1', 'pf-summer-2', 'pf-summer-3',
    ]);
    expect(PROFILE_BG_IDS.slice(-16)).toEqual([...LEGACY_SEASON_BG_IDS, ...SEASON_BG_IDS]); // appended at the end, never reordered
    expect(new Set(PROFILE_BG_IDS).size).toBe(PROFILE_BG_IDS.length);
    for (const id of PROFILE_BG_IDS) expect(id.length).toBeLessThanOrEqual(16);
  });
});

describe('decodeProfileBg (strict)', () => {
  const table: [string, unknown, string | undefined][] = [
    ['animated preset', 'fx-aurora', 'fx-aurora'],
    ['still preset', 'dusk', 'dusk'],
    ['palette colour', 'c-azure', 'c-azure'],
    ['season', 'pf-autumn', 'pf-autumn'],
    ['season', 'pf-winter', 'pf-winter'],
    ['season', 'pf-spring', 'pf-spring'],
    ['season', 'pf-summer', 'pf-summer'],
    ['season variation', 'pf-autumn-1', 'pf-autumn-1'],
    ['season variation', 'pf-winter-2', 'pf-winter-2'],
    ['season variation', 'pf-spring-3', 'pf-spring-3'],
    ['season variation', 'pf-summer-3', 'pf-summer-3'],
    ['a variation this build does not have', 'pf-winter-4', ''],
    ['variation 0', 'pf-winter-0', ''],
    ['a season-like id with a wrong separator', 'pf-winter_1', undefined],
    ['a season of a newer client', 'pf-monsoon', ''],
    ['empty = none / retracted', '', ''],
    ['well-formed but unknown (a newer client’s) = none', 'fx-future', ''],
    ['palette id without the prefix is not a palette colour', 'azure', ''],
    ['too long (17)', 'a'.repeat(17), undefined],
    ['upper case', 'Sky', undefined],
    ['css / html injection', 'x;background:url(//e)', undefined],
    ['<script>', '<script>', undefined],
    ['url', 'https://example.com/a', undefined],
    ['__proto__ as a value', '__proto__', undefined],
    ['constructor as a value', 'constructor', ''],
    ['leading space', ' sky', undefined],
    ['newline', 'sky\n', undefined],
    ['number', 5, undefined],
    ['null', null, undefined],
    ['object', { id: 'sky' }, undefined],
    ['array', ['sky'], undefined],
    ['boolean', true, undefined],
  ];
  it.each(table)('%s', (_n, v, out) => expect(decodeProfileBg(v)).toBe(out));
  it('seasonOf / canonSeasonBg: a bare season is variation 1; nothing else is a season', () => {
    expect(seasonOf('pf-winter')).toEqual({ season: 'winter', n: 1 });
    expect(seasonOf('pf-summer-3')).toEqual({ season: 'summer', n: 3 });
    expect(canonSeasonBg('pf-spring')).toBe('pf-spring-1');
    expect(canonSeasonBg('pf-spring-2')).toBe('pf-spring-2');
    expect(canonSeasonBg('fx-snow')).toBe('fx-snow');
    for (const v of ['pf-winter-4', 'pf-winter-0', 'pf-monsoon', 'pf-', 'fx-snow', '', 5, null, undefined, 'pf-winter-12', 'PF-WINTER']) {
      expect(seasonOf(v)).toBeNull();
      expect(isSeasonBg(v)).toBe(false);
    }
    for (const id of [...LEGACY_SEASON_BG_IDS, ...SEASON_BG_IDS]) expect(isSeasonBg(id)).toBe(true);
  });
  it('isKnownProfileBg: only table members', () => {
    for (const id of PROFILE_BG_IDS) expect(isKnownProfileBg(id)).toBe(true);
    for (const v of ['', 'toString', '__proto__', 'hasOwnProperty', 'fx-future', 5, null, undefined]) expect(isKnownProfileBg(v)).toBe(false);
  });
});

describe('profile body with bg', () => {
  it('keeps a known id and "" and applies the rest of the profile either way', () => {
    expect(dec({ v: 1, t: 'profile', name: 'A', bg: 'fx-snow' })).toEqual({ v: 1, t: 'profile', name: 'A', avatar: undefined, bg: 'fx-snow' });
    expect(dec({ v: 1, t: 'profile', name: 'A', bg: '' })).toMatchObject({ name: 'A', bg: '' });
    expect(dec({ v: 1, t: 'profile', name: 'A', bg: 'fx-future' })).toMatchObject({ name: 'A', bg: '' });
  });
  it('drops a malformed bg but keeps the name; absent stays absent', () => {
    for (const bg of [5, null, {}, [], 'X'.repeat(40), '<b>', '__proto__']) {
      const b = dec({ v: 1, t: 'profile', name: 'A', bg }) as ProfileBody;
      expect(b.name).toBe('A');
      expect('bg' in b).toBe(false);
    }
    expect('bg' in (dec({ v: 1, t: 'profile', name: 'A' }) as ProfileBody)).toBe(false);
  });
  it('a __proto__ key in the JSON never pollutes or reaches the body', () => {
    const b = dec('{"v":1,"t":"profile","name":"A","__proto__":{"bg":"sky"},"bg":"nope-x"}') as ProfileBody;
    expect(b.bg).toBe('');
    expect(({} as { bg?: string }).bg).toBeUndefined();
    expect(Object.keys(b).sort()).toEqual(['avatar', 'bg', 'name', 't', 'v']);
  });
  it('an old client reads only name / avatar / app / b: the extra field changes nothing it uses', () => {
    const oldRead = (o: Record<string, unknown>) => ({ name: o.name, avatar: o.avatar, app: o.app, b: o.b });
    const withBg = { v: 1, t: 'profile', name: 'A', app: 'v1.7.1', b: 'a1b2c3d4', bg: 'fx-aurora' };
    const { bg: _bg, ...without } = withBg;
    void _bg;
    expect(oldRead(withBg)).toEqual(oldRead(without));
    // and OUR decoder reads a body from an old client (no bg) as "unchanged"
    expect('bg' in (dec(without) as ProfileBody)).toBe(false);
  });
  it('round trip through encodeBody', () => {
    const b: ProfileBody = { v: 1, t: 'profile', name: 'A', bg: 'c-ruby' };
    expect(dec(JSON.stringify(JSON.parse(new TextDecoder().decode(encodeBody(b)))))).toMatchObject({ name: 'A', bg: 'c-ruby' });
  });
});

async function bootRx(store = new MemoryStore()) {
  const be = new FakeBackend();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 't', displayName: 'Me', appLock: { passphrase: 'pw pw pw pw pw pw' } });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(20);
  return { e, chatId };
}

describe('receiving a profile background', () => {
  it('stores it per contact, ignores absent, clears on "", emits `profile`, survives lock/unlock, sealed at rest, gone with the wipe', async () => {
    const raw = new MemoryStore();
    const { e, chatId } = await bootRx(raw);
    const ann = await addPeer(e, chatId);
    await ann.installChain();
    const events: string[][] = [];
    e.subscribe((t, p) => t === 'profile' && events.push((p as { userIds: string[] }).userIds));
    let seq = 0;
    const base = Date.now() - 1_000_000;
    const ingest = async (body: unknown, stamp: number) => {
      const m = await ann.seal(body as never, ++seq);
      m.ts = base + stamp; // the server time orders profiles, not the processing order
      await ctxOf(e).msgs.ingest(chatId, [m]);
    };
    await ingest({ v: 1, t: 'profile', name: 'Ann', bg: 'fx-embers' }, 100);
    await until('set', () => e.contactBackground(ann.userId) === 'fx-embers');
    expect(events.flat()).toContain(ann.userId);
    await ingest({ v: 1, t: 'profile', name: 'Ann 2' }, 200); // an old client / no bg: unchanged
    await until('renamed', () => e.getChat(chatId)!.members.find((m) => m.userId === ann.userId)!.name === 'Ann 2');
    expect(e.contactBackground(ann.userId)).toBe('fx-embers');
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: 'not a real id!' }, 250); // malformed: dropped, still unchanged
    await sleep(30);
    expect(e.contactBackground(ann.userId)).toBe('fx-embers');
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: 'zzz-unknown' }, 300); // a newer client's id: none
    await until('unknown clears', () => e.contactBackground(ann.userId) === undefined);
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: 'c-teal' }, 400);
    await until('colour', () => e.contactBackground(ann.userId) === 'c-teal');
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: 'fx-rain' }, 350); // older than the newest applied: ignored
    await sleep(30);
    expect(e.contactBackground(ann.userId)).toBe('c-teal');
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: '' }, 500); // retraction
    await until('retracted', () => e.contactBackground(ann.userId) === undefined);
    await ingest({ v: 1, t: 'profile', name: 'Ann 2', bg: 'fx-embers' }, 600);
    await until('set again', () => e.contactBackground(ann.userId) === 'fx-embers');
    // sealed at rest: the id is not readable in the store; it comes back after a lock / unlock
    expect(leaks(raw.snapshot(), 'fx-embers')).toBe(false);
    await e.lock();
    await e.unlock('pw pw pw pw pw pw');
    expect(e.contactBackground(ann.userId)).toBe('fx-embers');
    await e.logoutAndWipe();
    expect(await raw.listContacts()).toEqual([]);
    expect(leaks(raw.snapshot(), 'fx-embers')).toBe(false);
  });
});

// ---- sending ---------------------------------------------------------------------------------

async function bootTx(n = 2) {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const timers = new TestTimers();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30, lockIterations: 1000, minIterations: 1000, timers, now: timers.now });
  await e.onboard({ setupToken: 't' });
  const chats: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = await e.createChat('direct');
    await addPeer(e, id);
    const next = { ...ctxOf(e).chats.get(id)!, lastActivityTs: 1000 + i };
    await ctxOf(e).apply([put('chats', next)]);
    ctxOf(e).chats.set(id, next);
    chats.push(id);
  }
  await e.start();
  await until('online', () => e.connectionState === 'connected' && ctxOf(e).msgs.ready());
  await e.setProfile({ name: 'Me' });
  await until('drained', () => ctxOf(e).outbox.size === 0);
  return { e, chats };
}
const sentProfiles = async (e: Engine): Promise<{ chatId: string; body: ProfileBody }[]> => {
  const out: { chatId: string; body: ProfileBody }[] = [...ctxOf(e).outbox.values()].filter((o: OutboxRecord) => o.body.t === 'profile').map((o) => ({ chatId: o.chatId, body: o.body as ProfileBody }));
  for (const id of ctxOf(e).chats.keys()) for (const m of await ctxOf(e).store.queryMessages(id, { limit: 500, order: 'asc' })) if (m.outgoing && m.body?.t === 'profile') out.push({ chatId: id, body: m.body as ProfileBody });
  return out;
};
const settle = async (e: Engine) => until('drained', () => ctxOf(e).outbox.size === 0);

describe('sending my profile background', () => {
  it('sharing is off by default: nothing is sent, `bg` is absent from every profile body', async () => {
    const { e, chats } = await bootTx();
    expect(await e.getProfile()).toEqual({ name: 'Me' });
    await e.setProfile({ name: 'Me again' });
    await settle(e);
    const rows = await sentProfiles(e);
    expect(rows.length).toBe(chats.length * 2);
    for (const r of rows) expect('bg' in r.body).toBe(false);
    await e.stop();
  });

  it('choosing a background with sharing off sends nothing and does not bump rev; it is stored and read back', async () => {
    const { e, chats } = await bootTx();
    const before = await sentProfiles(e);
    const rev = (await ctxOf(e).store.getSetting<{ rev: number }>('profile'))!.rev;
    await e.setProfileBackground('fx-aurora', false);
    await settle(e);
    expect((await sentProfiles(e)).length).toBe(before.length);
    expect((await ctxOf(e).store.getSetting<{ rev: number }>('profile'))!.rev).toBe(rev);
    expect(await e.getProfile()).toEqual({ name: 'Me', bg: 'fx-aurora' });
    await e.setProfile({ name: 'Me 2' }); // a later name change still carries no bg
    await settle(e);
    for (const r of await sentProfiles(e)) expect('bg' in r.body).toBe(false);
    expect(chats.length).toBe(2);
    await e.stop();
  });

  it('sharing on: one light profile with the id per chat (rev bumped, markers current); a new pick re-sends; name changes keep carrying it', async () => {
    const { e, chats } = await bootTx();
    const rev0 = (await ctxOf(e).store.getSetting<{ rev: number }>('profile'))!.rev;
    await e.setProfileBackground('fx-aurora', true);
    await settle(e);
    let withBg = (await sentProfiles(e)).filter((r) => r.body.bg === 'fx-aurora');
    expect(withBg.map((r) => r.chatId).sort()).toEqual([...chats].sort());
    for (const r of withBg) {
      expect(r.body.avatar).toBeUndefined();
      expect(JSON.stringify(r.body).length).toBeLessThan(200);
    }
    expect((await ctxOf(e).store.getSetting<{ rev: number }>('profile'))!.rev).toBe(rev0 + 1);
    for (const id of chats) expect(ctxOf(e).chats.get(id)!.profSent!.rev).toBe(rev0 + 1);
    await e.setProfileBackground('fx-aurora', true); // unchanged: nothing
    await settle(e);
    expect((await sentProfiles(e)).filter((r) => r.body.bg === 'fx-aurora').length).toBe(chats.length);
    await e.setProfileBackground('c-ruby', true);
    await settle(e);
    expect((await sentProfiles(e)).filter((r) => r.body.bg === 'c-ruby').length).toBe(chats.length);
    await e.setProfile({ name: 'Renamed' });
    await settle(e);
    withBg = (await sentProfiles(e)).filter((r) => r.body.name === 'Renamed');
    expect(withBg.length).toBe(chats.length);
    for (const r of withBg) expect(r.body.bg).toBe('c-ruby');
    expect(await e.getProfile()).toEqual({ name: 'Renamed', bg: 'c-ruby', bgShare: true });
    await e.stop();
  });

  it('turning sharing off retracts (bg "" in every chat) and later profiles keep saying so; the local choice stays', async () => {
    const { e, chats } = await bootTx();
    await e.setProfileBackground('dusk', true);
    await settle(e);
    await e.setProfileBackground('dusk', false);
    await settle(e);
    const last = (await sentProfiles(e)).filter((r) => r.body.bg === '');
    expect(last.map((r) => r.chatId).sort()).toEqual([...chats].sort());
    expect(await e.getProfile()).toEqual({ name: 'Me', bg: 'dusk' });
    await e.setProfile({ name: 'Me 3' });
    await settle(e);
    // the retraction was sent once; later profiles carry no `bg` at all
    for (const r of (await sentProfiles(e)).filter((x) => x.body.name === 'Me 3')) expect('bg' in r.body).toBe(false);
    // clearing the background while sharing is on also retracts
    await e.setProfileBackground('dusk', true);
    await settle(e);
    await e.setProfileBackground('', true);
    await settle(e);
    expect((await sentProfiles(e)).filter((r) => r.body.bg === '').length).toBeGreaterThanOrEqual(chats.length * 2);
    await e.stop();
  });

  it('a forced / new-chat / join send carries bg while sharing is ON, and none while it is off or was never sent', async () => {
    const { e, chats } = await bootTx(1);
    await e.setProfileBackground('fx-snow', true);
    await settle(e);
    const id2 = await e.createChat('direct'); // a chat created later: its first (forced) profile item
    await addPeer(e, id2);
    const q = await ctxOf(e).profsync.sendTo(id2, { force: true });
    expect(q).not.toBeNull();
    expect((ctxOf(e).outbox.get(q!)!.body as ProfileBody).bg).toBe('fx-snow');
    await settle(e);
    // sharing off: the new chat WAS sent an id, so it gets the retraction; a chat created after that was never sent one and learns nothing
    await e.setProfileBackground('fx-snow', false);
    await settle(e);
    const id3 = await e.createChat('direct');
    await addPeer(e, id3);
    const q3 = await ctxOf(e).profsync.sendTo(id3, { force: true });
    expect('bg' in (ctxOf(e).outbox.get(q3!)!.body as ProfileBody)).toBe(false);
    const rows = await sentProfiles(e);
    expect(rows.filter((r) => r.chatId === id2 && r.body.bg === '').length).toBe(1);
    expect(rows.filter((r) => r.chatId === id3 && 'bg' in r.body).length).toBe(0);
    expect(chats.length).toBe(1);
    await e.stop();
  });

  it('a chat that never received an id never gets a retraction (sharing on then off while that chat is not active)', async () => {
    const { e, chats } = await bootTx(2);
    // chat 1 is archived-like: make it non-active so the fan-out skips it
    const c1 = ctxOf(e).chats.get(chats[1]!)!;
    const gone = { ...c1, state: 'left' as const };
    await ctxOf(e).apply([put('chats', gone)]);
    ctxOf(e).chats.set(chats[1]!, gone);
    await e.setProfileBackground('c-azure', true);
    await settle(e);
    await e.setProfileBackground('c-azure', false);
    await settle(e);
    const rows = await sentProfiles(e);
    expect(rows.filter((r) => r.chatId === chats[0] && r.body.bg === 'c-azure').length).toBe(1);
    expect(rows.filter((r) => r.chatId === chats[0] && r.body.bg === '').length).toBe(1);
    expect(rows.filter((r) => r.chatId === chats[1] && 'bg' in r.body).length).toBe(0);
    await e.stop();
  });

  it('without a profile name the call is refused with BAD_ARGUMENT and nothing is stored', async () => {
    const be = new FakeBackend();
    const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, lockIterations: 1000, minIterations: 1000 });
    await e.onboard({ setupToken: 't' });
    expect(await e.getProfile()).toBeUndefined();
    await expect(e.setProfileBackground('dusk', true)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    expect(await e.getProfile()).toBeUndefined();
    await e.stop();
  });

  it('the device-move package carries neither my bg / bgShare nor a contact\'s bg', async () => {
    const { e, chatId } = await bootRx();
    const peer = await addPeer(e, chatId, { trust: 'verified' });
    await peer.installChain();
    await ctxOf(e).msgs.ingest(chatId, [await peer.seal({ v: 1, t: 'profile', name: 'Pia', bg: 'fx-waves' }, 1)]);
    await until('peer bg', () => e.contactBackground(peer.userId) === 'fx-waves');
    await e.setProfile({ name: 'Ann' });
    await e.setProfileBackground('fx-embers', true);
    const ctx = ctxOf(e);
    const pkg = await buildPackage(ctx, { oldIk: ctx.session.identityPub, link: new Uint8Array(123), linkSig: new Uint8Array(64), prefs: {}, avatars: true, skipped: 2000, ts: 1 }, []);
    const j = toJson(pkg);
    expect(j).not.toContain('fx-embers');
    expect(j).not.toContain('fx-waves');
    expect(j).not.toContain('bgShare');
    expect(JSON.parse(j).profile).toEqual({ name: 'Ann' });
    await e.stop();
  });

  it('re-pinning a contact (adoptKey) keeps its profile background', async () => {
    const { e, chatId } = await bootRx();
    const peer = await addPeer(e, chatId, { trust: 'verified' });
    await peer.installChain();
    await ctxOf(e).msgs.ingest(chatId, [await peer.seal({ v: 1, t: 'profile', name: 'Pia', bg: 'c-orchid' }, 1)]);
    await until('peer bg', () => e.contactBackground(peer.userId) === 'c-orchid');
    const ik = await generateIdentity(false);
    await ctxOf(e).chatsvc.adoptKey(peer.userId, peer.deviceId, ik.publicRaw, { keepTrust: false });
    expect(e.contactBackground(peer.userId)).toBe('c-orchid');
    await e.lock();
    await e.unlock('pw pw pw pw pw pw');
    expect(e.contactBackground(peer.userId)).toBe('c-orchid');
    await e.stop();
  });

  it('refuses an id outside the table', async () => {
    const { e } = await bootTx(1);
    for (const bad of ['nope', '__proto__', 'x'.repeat(40), 'c-nope']) await expect(e.setProfileBackground(bad, true)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    expect(await e.getProfile()).toEqual({ name: 'Me' });
    await e.stop();
  });
});
