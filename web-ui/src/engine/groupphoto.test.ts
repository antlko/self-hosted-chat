// @vitest-environment node
/** Group photo (PROTOCOL 5h) and admin roles: authorization by the locally known role, ordering, previews, the promote/demote flow and its frames. */
import { describe, expect, it, vi } from 'vitest';
import { ManualEnv } from '../api/env';
import { dumpIdb, leaks } from './atrest.test-util';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { openIdbStore } from '../store/idb';
import { MemoryStore } from '../store/memory';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { addPeer } from './peer.test-util';

vi.setConfig({ testTimeout: 30_000 });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, fn: () => unknown | Promise<unknown>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('timeout: ' + what);
    await sleep(5);
  }
};
const jpeg = (payload: string): string => btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, ...[...payload].map((c) => c.charCodeAt(0)), 0xff, 0xd9));
const P1 = jpeg('one!');
const P2 = jpeg('two!');

async function setup(kind: 'group' | 'direct' = 'group') {
  const be = new FakeBackend();
  const e = await Engine.create({ store: new MemoryStore(), baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  await e.onboard({ setupToken: 't' });
  const chatId = await e.createChat(kind, kind === 'group' ? 'G' : undefined);
  await e.start();
  await until('online', () => e.connectionState === 'connected');
  const a = await addPeer(e, chatId);
  await a.installChain();
  const b = await addPeer(e, chatId);
  await b.installChain();
  const ctx = e.internals.ctx;
  const frame = (op: 'promoted' | 'demoted', userId: string) => ctx.chatsvc.onMemberFrame({ chatId, op, userId });
  return { e, be, chatId, a, b, ctx, frame };
}
type S = Awaited<ReturnType<typeof setup>>;
const gp = (avatar: string, at: number) => ({ v: 1, t: 'gphoto', avatar, at }) as const;
let seq = 0;
const feed = async (s: S, who: S['a'], body: Parameters<S['a']['seal']>[0]) => s.ctx.msgs.ingest(s.chatId, [await who.seal(body, ++seq)]);

describe('receiving a group photo: only an admin (as known locally) may change it', () => {
  it('a plain member is ignored; after a promoted frame the same sender is honoured; after a demoted frame ignored again', async () => {
    seq = 0;
    const s = await setup();
    await feed(s, s.a, gp(P1, 10));
    expect(s.e.getChat(s.chatId)!.avatar).toBeUndefined();
    await s.frame('promoted', s.a.userId);
    await feed(s, s.a, gp(P1, 11));
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P1);
    expect(s.e.getChat(s.chatId)!.avatarKey).toBeTruthy();
    await s.frame('demoted', s.a.userId);
    await feed(s, s.a, gp(P2, 12));
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P1); // an ex-admin cannot change it
    await feed(s, s.a, gp('', 13));
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P1);
    await s.e.stop();
  });

  it('a second admin may replace and remove it; older (stale) changes never win; removal is a dated tombstone', async () => {
    seq = 0;
    const s = await setup();
    await s.frame('promoted', s.a.userId);
    await s.frame('promoted', s.b.userId);
    await feed(s, s.a, gp(P1, 20));
    await feed(s, s.b, gp(P2, 30));
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P2);
    await feed(s, s.a, gp(P1, 25)); // older
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P2);
    await feed(s, s.a, gp('', 40));
    expect(s.e.getChat(s.chatId)!.avatar).toBeUndefined();
    await feed(s, s.b, { v: 1, t: 'meta', op: 'photo', avatar: P2, at: 30 }); // a stale hand-over must not resurrect it
    expect(s.e.getChat(s.chatId)!.avatar).toBeUndefined();
    await s.e.stop();
  });

  it('a malformed photo from an admin is unknown and changes nothing; a direct chat never takes a group photo', async () => {
    seq = 0;
    const s = await setup();
    await s.frame('promoted', s.a.userId);
    await feed(s, s.a, gp(P1, 5));
    await feed(s, s.a, { v: 1, t: 'gphoto', avatar: btoa('<svg onload=alert(1)>'), at: 6 } as never);
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P1);
    const d = await setup('direct');
    await d.ctx.chatsvc.applyGroupPhoto(d.chatId, d.a.userId, P1, 5);
    expect(d.e.getChat(d.chatId)!.avatar).toBeUndefined();
    await s.e.stop();
    await d.e.stop();
  });

  it('the newcomer hand-over (meta photo) from an admin is applied once; from a member it is ignored', async () => {
    seq = 0;
    const s = await setup();
    await feed(s, s.b, { v: 1, t: 'meta', op: 'photo', avatar: P1, at: 7 });
    expect(s.e.getChat(s.chatId)!.avatar).toBeUndefined();
    await s.frame('promoted', s.a.userId);
    await feed(s, s.a, { v: 1, t: 'meta', op: 'photo', avatar: P1, at: 7 });
    expect(s.e.getChat(s.chatId)!.avatar).toBe(P1);
    await s.e.stop();
  });

  it('a photo change is a previewable line (unread +1, preview kind gphoto); the hand-over is silent', async () => {
    seq = 0;
    const s = await setup();
    await s.frame('promoted', s.a.userId);
    await feed(s, s.a, gp(P1, 5));
    expect(s.e.getChat(s.chatId)!.lastMessage).toMatchObject({ kind: 'gphoto', outgoing: false });
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    await feed(s, s.a, { v: 1, t: 'meta', op: 'photo', avatar: P2, at: 9 });
    expect(s.e.getChat(s.chatId)!.unread).toBe(1);
    await s.e.stop();
  });
});

describe('setGroupPhoto (admin)', () => {
  it('queues a gphoto message, shows it locally at once, previews it as outgoing, and removal clears it', async () => {
    seq = 0;
    const s = await setup();
    await s.e.setGroupPhoto(s.chatId, P1);
    const c = s.e.getChat(s.chatId)!;
    expect(c.avatar).toBe(P1);
    expect(c.lastMessage).toMatchObject({ kind: 'gphoto', outgoing: true });
    await until('sent', () => s.be.received.length === 1);
    await s.e.setGroupPhoto(s.chatId, null);
    expect(s.e.getChat(s.chatId)!.avatar).toBeUndefined();
    await until('sent 2', () => s.be.received.length === 2);
    const rows = (await s.e.loadLatest(s.chatId, 50)).messages.filter((m) => m.kind === 'gphoto');
    expect(rows.map((m) => (m.body as { avatar: string }).avatar)).toEqual([P1, '']);
    await s.e.stop();
  });

  it('is refused for a non-admin (even if the UI is bypassed), a direct chat and an invalid photo', async () => {
    seq = 0;
    const s = await setup();
    await expect(s.e.setGroupPhoto(s.chatId, 'not a photo')).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    await s.frame('demoted', s.ctx.session.userId); // my own role drops (a demoted frame for me)
    expect(s.e.getChat(s.chatId)!.role).toBe('member');
    await expect(s.e.setGroupPhoto(s.chatId, P1)).rejects.toMatchObject({ code: 'NOT_ADMIN' });
    const d = await setup('direct');
    await expect(d.e.setGroupPhoto(d.chatId, P1)).rejects.toMatchObject({ code: 'NOT_GROUP' });
    await s.e.stop();
    await d.e.stop();
  });
});

describe('setMemberRole (promote / demote)', () => {
  it('calls the server, then promotes locally (member record), and demote reverses it', async () => {
    const s = await setup();
    await s.e.setMemberRole(s.chatId, s.a.userId, 'admin');
    expect(s.be.roleCalls).toEqual([{ chatId: s.chatId, userId: s.a.userId, role: 'admin' }]);
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.a.userId)!.role).toBe('admin');
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.b.userId)!.role).toBe('member');
    await s.e.setMemberRole(s.chatId, s.a.userId, 'member');
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.a.userId)!.role).toBe('member');
    await s.e.stop();
  });

  it('a server refusal changes nothing locally', async () => {
    const s = await setup();
    s.be.roleStatus = 403;
    await expect(s.e.setMemberRole(s.chatId, s.a.userId, 'admin')).rejects.toBeTruthy();
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.a.userId)!.role).toBe('member');
    await s.e.stop();
  });

  it('guards: not self, not an unknown member, not a non-admin caller, not a direct chat', async () => {
    const s = await setup();
    await expect(s.e.setMemberRole(s.chatId, s.ctx.session.userId, 'member')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(s.e.setMemberRole(s.chatId, 'nobody', 'admin')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await s.frame('demoted', s.ctx.session.userId);
    await expect(s.e.setMemberRole(s.chatId, s.a.userId, 'admin')).rejects.toMatchObject({ code: 'NOT_ADMIN' });
    expect(s.be.roleCalls).toEqual([]);
    const d = await setup('direct');
    await expect(d.e.setMemberRole(d.chatId, d.a.userId, 'admin')).rejects.toMatchObject({ code: 'NOT_GROUP' });
    await s.e.stop();
    await d.e.stop();
  });

  it('member frames: promoted / demoted update my own chat role and others; repeats are idempotent; a departed member is not resurrected', async () => {
    const s = await setup();
    const me = s.ctx.session.userId;
    await s.frame('demoted', me);
    expect(s.e.getChat(s.chatId)!.role).toBe('member');
    await s.frame('promoted', me);
    await s.frame('promoted', me);
    expect(s.e.getChat(s.chatId)!.role).toBe('admin');
    await s.frame('promoted', s.b.userId);
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.b.userId)!.role).toBe('admin');
    await s.ctx.chatsvc.onMemberFrame({ chatId: s.chatId, op: 'leave', userId: s.b.userId });
    await s.frame('demoted', s.b.userId);
    expect(s.e.getChat(s.chatId)!.members.find((m) => m.userId === s.b.userId)!.left).toBe(true);
    await s.e.stop();
  });
});

describe('group photo sealed at rest', () => {
  const M = jpeg('MARKER-GPHOTO-5521-' + 'q'.repeat(40));
  for (const kind of ['memory', 'idb'] as const) {
    it(`${kind} store: not readable in the raw store, back after lock/unlock`, async () => {
      const factory = new IDBFactory();
      const raw = kind === 'memory' ? new MemoryStore() : await openIdbStore('gphoto-atrest', factory, IDBKeyRange);
      const be = new FakeBackend();
      const e = await Engine.create({ store: raw as MemoryStore, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, lockIterations: 1000, minIterations: 1000 });
      await e.onboard({ setupToken: 't', displayName: 'Me', appLock: { passphrase: 'pw pw pw pw pw pw' } });
      const chatId = await e.createChat('group', 'G');
      await e.start();
      await until('online', () => e.connectionState === 'connected');
      await e.setGroupPhoto(chatId, M);
      await sleep(30);
      const dump = () => (kind === 'memory' ? (raw as MemoryStore).snapshot() : dumpIdb(factory, 'gphoto-atrest'));
      expect(leaks(await dump(), M)).toBe(false);
      expect(leaks(await dump(), 'MARKER-GPHOTO-5521')).toBe(false);
      await e.lock();
      await e.unlock('pw pw pw pw pw pw');
      expect(e.getChat(chatId)!.avatar).toBe(M);
      expect(e.getChat(chatId)!.avatarKey).toBeTruthy();
      await e.stop();
    });
  }
});
