// @vitest-environment node
/** Profile photo: wire validation (untrusted input), authenticated-sender application, sealed storage, old-format compatibility, setProfile semantics. */
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { openIdbStore } from '../store/idb';
import { MemoryStore } from '../store/memory';
import { AVATAR_MAX_B64, decodeBody, encodeBody, isValidAvatar, type MessageBody } from './body';
import { dumpIdb, leaks } from './atrest.test-util';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';
import { enc } from './text';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};

/** A syntactically valid JPEG shell: SOI, APP0, `payload`, EOI. Distinct payload = distinct string. */
function fakeJpeg(payload: string, pad = 0): string {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...[...payload].map((c) => c.charCodeAt(0)), ...new Array(pad).fill(7), 0xff, 0xd9];
  return btoa(String.fromCharCode(...bytes));
}
const b64of = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe('isValidAvatar (strict, untrusted wire input)', () => {
  const good = fakeJpeg('hello avatar');
  const table: [string, unknown, boolean][] = [
    ['valid JPEG', good, true],
    ['PNG magic', b64of([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xd9]), false],
    ['SVG as base64', btoa('<svg onload="alert(1)" xmlns="http://www.w3.org/2000/svg"></svg>'), false],
    ['SVG as base64 behind JPEG magic is still checked by magic only: raw svg is refused', btoa('<svg/>'), false],
    ['data: URL', 'data:image/jpeg;base64,' + good, false],
    ['https URL', 'https://example.com/a.jpg', false],
    ['too long', fakeJpeg('x', 24_000), false],
    ['sliced mid-stream (no EOI)', fakeJpeg('x', 17_994).slice(0, 24_000), false], // sliced: no longer ends with EOI (cap itself is checked below)
    ['bad alphabet (url-safe)', good.replace(/\+/g, '-').replace(/\//g, '_') + '-_-_', false],
    ['bad alphabet (space)', good.slice(0, 8) + ' ' + good.slice(9), false],
    ['whitespace / newline', good + '\n', false],
    ['not padded to 4', good.replace(/=+$/, '') + 'A', false],
    ['truncated (no EOI)', b64of([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]), false],
    ['only SOI', b64of([0xff, 0xd8, 0xff, 0xd9]), false],
    ['empty string (the removal marker is not an image)', '', false],
    ['number', 5, false],
    ['null', null, false],
    ['object', { a: 1 }, false],
    ['array', [good], false],
  ];
  it.each(table)('%s', (_n, v, ok) => expect(isValidAvatar(v)).toBe(ok));
  it('the cap is on the base64 length: at the cap passes, one group over fails', () => {
    // payload sized so that the base64 string is exactly AVATAR_MAX_B64 characters
    const bytes = new Array((AVATAR_MAX_B64 / 4) * 3).fill(1);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    bytes[2] = 0xff;
    bytes[bytes.length - 2] = 0xff;
    bytes[bytes.length - 1] = 0xd9;
    const at = b64of(bytes);
    expect(at.length).toBe(AVATAR_MAX_B64);
    expect(isValidAvatar(at)).toBe(true);
    expect(isValidAvatar(b64of([...bytes, 1, 1, 0xff, 0xd9]))).toBe(false);
  });
});

describe('profile body decoding', () => {
  const dec = (o: unknown) => decodeBody(enc.encode(JSON.stringify(o)));
  const good = fakeJpeg('ok');
  it('keeps a valid avatar, and "" (removed)', () => {
    expect(dec({ v: 1, t: 'profile', name: 'Ann', avatar: good })).toEqual({ v: 1, t: 'profile', name: 'Ann', avatar: good });
    expect(dec({ v: 1, t: 'profile', name: 'Ann', avatar: '' })).toEqual({ v: 1, t: 'profile', name: 'Ann', avatar: '' });
  });
  it('old format (no avatar) decodes without one', () => {
    expect(dec({ v: 1, t: 'profile', name: 'Ann' })!).toMatchObject({ name: 'Ann' });
    expect((dec({ v: 1, t: 'profile', name: 'Ann' }) as { avatar?: string }).avatar).toBeUndefined();
  });
  it.each([
    ['svg', btoa('<svg onload=alert(1)>')],
    ['data url', 'data:image/jpeg;base64,' + good],
    ['png', b64of([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 0xff, 0xd9])],
    ['too long', 'A'.repeat(AVATAR_MAX_B64 + 4)],
    ['number', 12],
    ['object', { x: 1 }],
  ])('a hostile avatar (%s) is dropped but the name is kept', (_n, avatar) => {
    const b = dec({ v: 1, t: 'profile', name: 'Mallory', avatar }) as { name: string; avatar?: string };
    expect(b.name).toBe('Mallory');
    expect(b.avatar).toBeUndefined();
  });
  it('encode/decode round trip', () => {
    const body: MessageBody = { v: 1, t: 'profile', name: 'Ann', avatar: good };
    expect(decodeBody(encodeBody(body))).toEqual(body);
  });
});

async function boot(store: MemoryStore = new MemoryStore(), lock = false) {
  const be = new FakeBackend();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, lockIterations: 1000, minIterations: 1000 });
  await e.onboard({ setupToken: 't', displayName: 'Me', ...(lock ? { appLock: { passphrase: 'pw pw pw pw pw pw' } } : {}) });
  const chatId = await e.createChat('group', 'G');
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  await sleep(20);
  return { e, be, chatId };
}
const avatarOf = (e: Engine, chatId: string, userId: string) => e.getChat(chatId)!.members.find((m) => m.userId === userId)!.avatar;

describe('receiving avatars', () => {
  it('applies to the AUTHENTICATED sender only, ignores identity claims inside the body, and handles update/old-format/removal', async () => {
    const { e, chatId } = await boot();
    const ann = await addPeer(e, chatId);
    const bob = await addPeer(e, chatId);
    await ann.installChain();
    await bob.installChain();
    const ctx = e.internals.ctx;
    const A1 = fakeJpeg('ann-1');
    const events: string[][] = [];
    e.subscribe((t, p) => t === 'profile' && events.push((p as { userIds: string[] }).userIds));

    // Bob's message claims to be about Ann (extra userId fields are not part of the format and are ignored)
    await ctx.msgs.ingest(chatId, [await bob.seal({ v: 1, t: 'profile', name: 'Bob', avatar: A1, userId: ann.userId, from: ann.userId } as unknown as MessageBody, 50)]);
    await until('bob avatar', () => avatarOf(e, chatId, bob.userId) === A1);
    expect(avatarOf(e, chatId, ann.userId)).toBeUndefined();
    expect(ctx.contacts.get(ann.userId)!.name).toBeUndefined();
    expect(events).toContainEqual([bob.userId]);

    // old-format profile (no avatar) updates the name and leaves the avatar alone
    await ctx.msgs.ingest(chatId, [await bob.seal({ v: 1, t: 'profile', name: 'Bobby' }, 51)]);
    await until('bobby', () => e.getChat(chatId)!.members.find((m) => m.userId === bob.userId)!.name === 'Bobby');
    expect(avatarOf(e, chatId, bob.userId)).toBe(A1);

    // a hostile avatar is dropped, the name still applies, the old avatar stays
    await ctx.msgs.ingest(chatId, [await bob.seal({ v: 1, t: 'profile', name: 'Robert', avatar: btoa('<svg onload=alert(1)>') } as unknown as MessageBody, 52)]);
    await until('robert', () => e.getChat(chatId)!.members.find((m) => m.userId === bob.userId)!.name === 'Robert');
    expect(avatarOf(e, chatId, bob.userId)).toBe(A1);

    // a new valid avatar replaces it; "" removes it
    const A2 = fakeJpeg('bob-2');
    await ctx.msgs.ingest(chatId, [await bob.seal({ v: 1, t: 'profile', name: 'Robert', avatar: A2 }, 53)]);
    await until('A2', () => avatarOf(e, chatId, bob.userId) === A2);
    await ctx.msgs.ingest(chatId, [await bob.seal({ v: 1, t: 'profile', name: 'Robert', avatar: '' }, 54)]);
    await until('removed', () => avatarOf(e, chatId, bob.userId) === undefined);
    expect(ctx.contacts.get(bob.userId)).not.toHaveProperty('avatar');
    await e.stop();
  });

  it('direct chats surface the peer avatar in ChatSummary; groups do not', async () => {
    const { e, be } = await boot();
    const ctx = e.internals.ctx;
    const direct = await e.createChat('direct');
    void be;
    const p = await addPeer(e, direct);
    await p.installChain();
    const A = fakeJpeg('direct');
    await ctx.msgs.ingest(direct, [await p.seal({ v: 1, t: 'profile', name: 'Dee', avatar: A }, 50)]);
    await until('direct avatar', () => e.getChat(direct)!.avatar === A);
    expect(e.getChat(direct)!.members.find((m) => m.userId === p.userId)!.avatar).toBe(A);
    await e.stop();
  });
});

describe('setProfile with avatar', () => {
  it('undefined keeps, "" removes, a bad one is refused; own getProfile reflects it; rapid calls are coalesced', async () => {
    const { e, chatId } = await boot();
    const A = fakeJpeg('mine');
    await e.setProfile({ name: 'Me', avatar: A });
    expect(await e.getProfile()).toEqual({ name: 'Me', avatar: A });
    await e.setProfile({ name: 'Me2' }); // a rename must not drop the photo
    expect(await e.getProfile()).toEqual({ name: 'Me2', avatar: A });
    await expect(e.setProfile({ name: 'Me2', avatar: 'data:image/jpeg;base64,' + A })).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await expect(e.setProfile({ name: 'Me2', avatar: btoa('<svg/>') })).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    expect(await e.getProfile()).toEqual({ name: 'Me2', avatar: A });
    await e.setProfile({ name: 'Me2', avatar: '' });
    expect(await e.getProfile()).toEqual({ name: 'Me2' });

    // coalescing: 10 concurrent changes produce far fewer than 10 profile messages in the chat, and the LAST stored profile is what is sent last
    const before = [...e.internals.ctx.outbox.values()].filter((o) => o.chatId === chatId).length;
    const sent: string[] = [];
    const orig = e.internals.ctx.msgs.sendProfile.bind(e.internals.ctx.msgs);
    e.internals.ctx.msgs.sendProfile = async (id: string) => {
      sent.push(JSON.stringify(await e.getProfile()));
      return orig(id);
    };
    await Promise.all(Array.from({ length: 10 }, (_, i) => e.setProfile({ name: 'N' + i, avatar: fakeJpeg('v' + i) })));
    // the count depends on how the 10 writes interleave with the running flush; it is always far below one message per call
    expect(sent.length).toBeGreaterThanOrEqual(1);
    expect(sent.length).toBeLessThan(10);
    expect(JSON.parse(sent[sent.length - 1]!)).toEqual({ name: 'N9', avatar: fakeJpeg('v9') });
    expect(await e.getProfile()).toEqual({ name: 'N9', avatar: fakeJpeg('v9') }); // the LAST applied value is what is stored
    void before;
    await e.stop();
  });

  it('a name-only save that overlaps a photo save never writes the old photo back', async () => {
    const { e } = await boot();
    const A = fakeJpeg('old');
    const B = fakeJpeg('new');
    await e.setProfile({ name: 'Me', avatar: A });
    for (let i = 0; i < 20; i++) {
      // the rename starts first and the photo change right behind it, without waiting: neither may resurrect the other's old value
      await Promise.all([e.setProfile({ name: 'Rename' + i }), e.setProfile({ name: 'Rename' + i, avatar: i % 2 ? A : B })]);
      expect(await e.getProfile()).toEqual({ name: 'Rename' + i, avatar: i % 2 ? A : B });
      // and the reverse order: photo first, name-only behind it
      await Promise.all([e.setProfile({ name: 'P' + i, avatar: i % 2 ? B : A }), e.setProfile({ name: 'Q' + i })]);
      expect(await e.getProfile()).toEqual({ name: 'Q' + i, avatar: i % 2 ? B : A });
    }
    await e.stop();
  });

  it('the profile body sent into chats carries the avatar string and nothing else new', async () => {
    const { e, chatId } = await boot();
    const A = fakeJpeg('wire');
    await e.setProfile({ name: 'Me', avatar: A });
    await until('queued', () => [...e.internals.ctx.outbox.values()].some((o) => o.chatId === chatId));
    const bodies = [...e.internals.ctx.outbox.values()].filter((o) => o.chatId === chatId).map((o) => o.body as { t: string; avatar?: string; name?: string } | null);
    const last = bodies.filter((b) => b?.t === 'profile').pop();
    expect(last).toEqual({ v: 1, t: 'profile', name: 'Me', avatar: A });
    await e.setProfile({ name: 'Me', avatar: '' });
    const removal = [...e.internals.ctx.outbox.values()].filter((o) => o.chatId === chatId).map((o) => o.body as { t: string; avatar?: string } | null).filter((b) => b?.t === 'profile').pop();
    expect(removal?.avatar).toBe(''); // an explicit removal is sent as the empty string
    await e.stop();
  });
});

describe('avatars sealed at rest', () => {
  const A = fakeJpeg('MARKER-AVATAR-7731-' + 'z'.repeat(40));
  async function run(raw: MemoryStore | Awaited<ReturnType<typeof openIdbStore>>, dump: () => Promise<unknown> | unknown) {
    const { e, chatId } = await boot(raw as MemoryStore, true);
    const peer = await addPeer(e, chatId);
    await peer.installChain();
    await e.internals.ctx.msgs.ingest(chatId, [await peer.seal({ v: 1, t: 'profile', name: 'Pia', avatar: A }, 50)]);
    await until('applied', () => avatarOf(e, chatId, peer.userId) === A);
    await e.setProfile({ name: 'Me', avatar: A });
    await sleep(30);
    expect(leaks(await dump(), A), 'avatar found in the raw store').toBe(false);
    expect(leaks(await dump(), 'MARKER-AVATAR-7731'), 'avatar bytes found in the raw store').toBe(false);
    // survives a lock/unlock round trip (reloaded from the sealed record), together with the name; name-only contacts still open
    await e.lock();
    await expect(e.internals.ctx.store.listContacts()).rejects.toMatchObject({ code: 'LOCKED' }); // the photo is not readable without the LDK
    await e.unlock('pw pw pw pw pw pw');
    expect(avatarOf(e, chatId, peer.userId)).toBe(A);
    expect(e.getChat(chatId)!.members.find((m) => m.userId === peer.userId)!.name).toBe('Pia');
    expect(await e.getProfile()).toEqual({ name: 'Me', avatar: A });
    await e.stop();
  }
  it('in-memory store', async () => {
    const raw = new MemoryStore();
    await run(raw, () => raw.snapshot());
  });
  it('IndexedDB store', async () => {
    const factory = new IDBFactory();
    const raw = await openIdbStore('avatar-atrest', factory, IDBKeyRange);
    await run(raw, () => dumpIdb(factory, 'avatar-atrest'));
  });
  it('old name-only contact records (sealed as a bare string) still open', async () => {
    const raw = new MemoryStore();
    const { e, chatId } = await boot(raw, true);
    const peer = await addPeer(e, chatId);
    await e.internals.ctx.chatsvc.applyProfile(peer.userId, 'Old Style'); // no avatar: stored in the original format
    await e.lock();
    await e.unlock('pw pw pw pw pw pw');
    const m = e.getChat(chatId)!.members.find((x) => x.userId === peer.userId)!;
    expect(m.name).toBe('Old Style');
    expect(m.avatar).toBeUndefined();
    await e.stop();
  });

  it('logoutAndWipe leaves no contact record and no photo in the store', async () => {
    const raw = new MemoryStore();
    const { e, chatId } = await boot(raw, true);
    const peer = await addPeer(e, chatId);
    await peer.installChain();
    await e.internals.ctx.msgs.ingest(chatId, [await peer.seal({ v: 1, t: 'profile', name: 'Pia', avatar: A }, 50)]);
    await until('applied', () => avatarOf(e, chatId, peer.userId) === A);
    await e.logoutAndWipe();
    expect(await raw.listContacts()).toEqual([]);
    expect(leaks(raw.snapshot(), 'MARKER-AVATAR-7731')).toBe(false);
  });
});
