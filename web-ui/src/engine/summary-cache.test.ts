// @vitest-environment node
/** The per-chat summary cache: untouched chats keep their object, every input that feeds a summary updates exactly the chat it belongs to, and the cached listing always equals a from-scratch rebuild. */
import { describe, expect, it, vi } from 'vitest';
import type { ChatSummary } from './types';
import type { ChatRecord, ContactRecord, MemberRecord, OutboxRecord } from '../store/types';
import { seedEngine } from './seed.test-util';
import { addPeer } from './peer.test-util';
import { newUuid } from './util';

vi.setConfig({ testTimeout: 60_000 });

async function setup(n = 6) {
  const sd = await seedEngine(n, { start: true });
  const ctx = sd.e.internals.ctx;
  const build = (id: string): ChatSummary => (ctx.chatsvc as unknown as { build(id: string, c: ChatRecord): ChatSummary }).build(id, ctx.chats.get(id)!);
  const ids = sd.chats.map((c) => c.chatId);
  const snap = () => new Map(sd.e.listChats().map((s) => [s.chatId, s] as const));
  /** Run `change`, then every chat except `hit` must be the very same object and `hit` a different, correct one. */
  const only = async (hit: string | string[], change: () => unknown | Promise<unknown>) => {
    const before = snap();
    await change();
    await ctx.locks.drain();
    const after = snap();
    const hits = new Set(Array.isArray(hit) ? hit : [hit]);
    for (const id of ids) {
      if (hits.has(id)) {
        expect(after.get(id), id).not.toBe(before.get(id));
        expect(after.get(id)).toEqual(build(id));
      } else expect(after.get(id), id).toBe(before.get(id));
    }
  };
  return { sd, ctx, ids, build, snap, only, e: sd.e };
}

describe('summary identity', () => {
  it('repeated listChats/getChat return the same objects while nothing changed; ordering is newest activity first, id as tie-break', async () => {
    const { e, snap, ids, build, sd } = await setup(5);
    const a = e.listChats();
    const b = e.listChats();
    expect(b.every((s, i) => s === a[i])).toBe(true);
    expect(e.getChat(ids[2]!)).toBe(snap().get(ids[2]!));
    expect(a.map((s) => s.chatId)).toEqual([...ids].reverse()); // lastActivityTs rises with the index
    for (const s of a) expect(s).toEqual(build(s.chatId));
    await sd.e.stop();
  });
});

describe('each invalidation source updates exactly the affected chat', () => {
  it('draft', async () => {
    const t = await setup();
    await t.only(t.ids[1]!, () => t.e.setDraft(t.ids[1]!, 'hello'));
    expect(t.e.getChat(t.ids[1]!)!.draft).toBe('hello');
    await t.e.stop();
  });
  it('archive / unarchive', async () => {
    const t = await setup();
    await t.only(t.ids[2]!, () => t.e.archiveChat(t.ids[2]!));
    expect(t.e.getChat(t.ids[2]!)!.archived).toBe(true);
    await t.only(t.ids[2]!, () => t.e.unarchiveChat(t.ids[2]!));
    await t.e.stop();
  });
  it('a stored message (preview, unread, order) via the real receive path', async () => {
    const t = await setup(4);
    const p = await addPeer(t.e, t.ids[0]!);
    await p.installChain();
    await t.only(t.ids[0]!, async () => t.ctx.msgs.ingest(t.ids[0]!, [await p.seal('hi there', 1)]));
    const s = t.e.getChat(t.ids[0]!)!;
    expect(s.lastMessage?.preview).toBe('hi there');
    expect(s.unread).toBe(1);
    expect(t.e.listChats()[0]!.chatId).toBe(t.ids[0]!); // newest activity first
    await t.e.stop();
  });
  it('read cursor / unread (chat record replaced)', async () => {
    const t = await setup();
    const id = t.ids[3]!;
    await t.only(id, () => t.ctx.chats.set(id, { ...t.ctx.chats.get(id)!, unread: 4 }));
    expect(t.e.getChat(id)!.unread).toBe(4);
    await t.e.stop();
  });
  it('member change (promoted, left)', async () => {
    const t = await setup();
    const { chatId, peer } = t.sd.chats[4]!;
    await t.only(chatId, () => t.ctx.chatsvc.onMemberFrame({ chatId, op: 'promoted', userId: peer.userId }));
    expect(t.e.getChat(chatId)!.members.find((m) => m.userId === peer.userId)!.role).toBe('admin');
    await t.e.stop();
  });
  it('profile: name and photo of a contact update every chat with that user, and only those', async () => {
    const t = await setup();
    const { chatId, peer } = t.sd.chats[1]!;
    await t.only(chatId, () => t.ctx.chatsvc.applyProfile(peer.userId, 'Ann', 'QUJD', Date.now()));
    const s = t.e.getChat(chatId)!;
    expect(s.title).toBe('Ann');
    expect(s.avatar).toBe('QUJD');
    await t.e.stop();
  });
  it('outbox state of an outgoing preview', async () => {
    const t = await setup();
    const id = t.ids[5]!;
    const ob: OutboxRecord = { clientMsgId: newUuid(), chatId: id, ordinal: 1, envelope: new Uint8Array(1), body: { v: 1, t: 'text', text: 'x' }, createdAt: 5, state: 'pending', attempts: 0 };
    t.ctx.chats.set(id, { ...t.ctx.chats.get(id)!, lastPreview: { kind: 'text', text: 'x', ts: 5, outgoing: true, seq: null } });
    t.ctx.outbox.set(ob.clientMsgId, ob);
    expect(t.e.getChat(id)!.lastMessage!.status).toBe('pending');
    await t.only(id, () => t.ctx.outbox.set(ob.clientMsgId, { ...ob, state: 'failed' }));
    expect(t.e.getChat(id)!.lastMessage!.status).toBe('failed');
    await t.e.stop();
  });
  it('key change of a contact blocks only the chats the user is in', async () => {
    const t = await setup();
    const { chatId, peer } = t.sd.chats[2]!;
    const st = t.sd.stateOf(2);
    st.members.find((m) => m.userId === peer.userId)!.deviceId = newUuid();
    await t.only(chatId, () => t.ctx.chatsvc.applyChatState(st));
    expect(t.e.getChat(chatId)!.blockedBy).toEqual([peer.userId]);
    await t.e.stop();
  });
  it('catch-up stalled flag', async () => {
    const t = await setup();
    const id = t.ids[0]!;
    await t.only(id, () => (t.ctx.msgs as unknown as { stalled: Set<string> }).stalled.add(id));
    expect(t.e.getChat(id)!.syncStalled).toBe(true);
    await t.e.stop();
  });
  it('a presence event changes no summary (presence is not part of it)', async () => {
    const t = await setup();
    const before = t.snap();
    t.sd.be.inject({ t: 'presence', userId: t.sd.chats[0]!.peer.userId, online: true, lastSeenAt: null } as never);
    await new Promise((r) => setTimeout(r, 30));
    const after = t.snap();
    for (const id of t.ids) expect(after.get(id)).toBe(before.get(id));
    await t.e.stop();
  });
  it('a chat that disappears is gone from the listing', async () => {
    const t = await setup(3);
    const before = t.e.listChats().length;
    t.ctx.chats.delete(t.ids[1]!);
    expect(t.e.listChats().length).toBe(before - 1);
    expect(t.e.getChat(t.ids[1]!)).toBeUndefined();
    await t.e.stop();
  });
});

describe('avatarKey in the views', () => {
  it('follows the photo: set with it, changed with it, the same on the summary and the member view; groups carry none on the summary', async () => {
    const t = await setup(2);
    const { chatId, peer } = t.sd.chats[0]!;
    expect(t.e.getChat(chatId)!.avatarKey).toBeUndefined();
    await t.ctx.chatsvc.applyProfile(peer.userId, 'Ann', 'QUJD', Date.now());
    const k1 = t.e.getChat(chatId)!.avatarKey;
    expect(k1).toBeTruthy();
    expect(t.e.getChat(chatId)!.members.find((m) => m.userId === peer.userId)!.avatarKey).toBe(k1);
    expect(k1).toBe(t.ctx.contacts.get(peer.userId)!.avatarKey);
    await t.ctx.chatsvc.applyProfile(peer.userId, 'Ann', 'QUJE', Date.now() + 1);
    expect(t.e.getChat(chatId)!.avatarKey).not.toBe(k1);
    // a photo stored before keys existed still gets one
    t.ctx.contacts.set(peer.userId, { ...t.ctx.contacts.get(peer.userId)!, avatarKey: undefined });
    expect(t.e.getChat(chatId)!.avatarKey).toBeTruthy();
    await t.ctx.chatsvc.applyProfile(peer.userId, 'Ann', '', Date.now() + 2); // removed
    expect(t.e.getChat(chatId)!.avatarKey).toBeUndefined();
    expect(t.e.getChat(chatId)!.avatar).toBeUndefined();
    await t.e.stop();
  });
});

describe('model-based: cached listing == from-scratch rebuild after random event sequences', () => {
  for (const seed of [1, 2, 3]) {
    it(`seed ${seed}`, async () => {
      const t = await setup(8);
      let x = seed * 2654435761;
      const rnd = (n: number) => ((x = (x * 1664525 + 1013904223) >>> 0) % n);
      const pick = <T,>(a: T[]): T => a[rnd(a.length)]!;
      const kinds: ContactRecord['trust'][] = ['verified', 'unverified', 'awaiting', 'rejected', 'vouched'];
      for (let step = 0; step < 150; step++) {
        const k = rnd(9);
        const { chatId, peer } = pick(t.sd.chats);
        const ch = t.ctx.chats.get(chatId)!;
        const ct = t.ctx.contacts.get(peer.userId)!;
        if (k === 0) t.ctx.chats.set(chatId, { ...ch, unread: rnd(5), lastActivityTs: rnd(2000), lastPreview: rnd(2) ? { kind: 'text', text: 't' + rnd(9), ts: rnd(2000), outgoing: !!rnd(2), seq: rnd(2) ? rnd(9) : null } : undefined });
        else if (k === 1) t.ctx.contacts.set(peer.userId, { ...ct, name: rnd(2) ? 'n' + rnd(4) : undefined, avatar: rnd(2) ? 'A' + rnd(3) : undefined, trust: pick(kinds) });
        else if (k === 2) t.ctx.contacts.set(peer.userId, { ...ct, pendingChange: rnd(2) ? { identityPub: ct.identityPub, deviceId: newUuid(), detectedAt: 1 } : undefined });
        else if (k === 3) {
          const ms = t.ctx.members.get(chatId)!;
          ms.set(peer.userId, { ...ms.get(peer.userId)!, left: !!rnd(2), role: rnd(2) ? 'admin' : 'member', deliveredSeq: rnd(5), readSeq: rnd(5) } as MemberRecord);
        } else if (k === 4) await t.e.setDraft(chatId, rnd(2) ? 'd' + rnd(5) : '');
        else if (k === 5) await (rnd(2) ? t.e.archiveChat(chatId) : t.e.unarchiveChat(chatId));
        else if (k === 6) t.ctx.chats.set(chatId, { ...ch, name: rnd(2) ? 'g' + rnd(3) : undefined, state: pick(['active', 'left', 'removed'] as const), role: pick(['admin', 'member'] as const) });
        else if (k === 7) {
          const ob: OutboxRecord = { clientMsgId: 'o' + rnd(4) + chatId, chatId, ordinal: step, envelope: new Uint8Array(1), body: { v: 1, t: 'text', text: 'x' }, createdAt: 1, state: rnd(2) ? 'pending' : 'failed', attempts: 0 };
          if (rnd(3)) t.ctx.outbox.set(ob.clientMsgId, ob);
          else t.ctx.outbox.delete(ob.clientMsgId);
        } else if (k === 8) t.ctx.chats.set(chatId, { ...ch, trustedUsers: rnd(2) ? [t.ctx.session.userId] : [t.ctx.session.userId, peer.userId] });
        if (rnd(3) === 0 || step % 10 === 9) {
          const cached = t.e.listChats();
          const fresh = [...t.ctx.chats.keys()].map((id) => t.build(id)).sort((a, b) => b.lastActivityTs - a.lastActivityTs || (a.chatId < b.chatId ? -1 : 1));
          expect(cached).toEqual(fresh);
        }
      }
      await t.e.stop();
    });
  }
});
