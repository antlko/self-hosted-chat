/** Test helper: an engine with N seeded direct/group chats (one verified peer each, a sender chain, everything already "distributed"), and the chat_state the server would resend. */
import { ManualEnv } from '../api/env';
import type { ChatStateBody } from '../api/types';
import { generateIdentity } from '../crypto';
import { MemoryStore } from '../store/memory';
import { type ChatRecord, type ContactRecord, type MemberRecord, type StoreOp, put } from '../store/types';
import { Engine } from './engine';
import { FakeBackend } from './fake-backend.test-util';
import { b64, newUuid } from './util';

export interface Seeded {
  e: Engine;
  be: FakeBackend;
  store: MemoryStore;
  chats: { chatId: string; peer: ContactRecord }[];
  /** The chat_state the server resends on hello for chat i: equal to what we hold. */
  stateOf(i: number): ChatStateBody;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function seedEngine(n: number, opts: { start?: boolean; kind?: 'direct' | 'group' } = {}): Promise<Seeded> {
  const be = new FakeBackend();
  const store = new MemoryStore();
  const e = await Engine.create({ store, baseUrl: 'http://fake', origin: 'http://fake', fetch: be.fetch, webSocket: be.webSocket, env: new ManualEnv(), storage: null, allowUnlockedSingleTab: true, ackDebounceMs: 5, sendRetryMs: 30 });
  await e.onboard({ setupToken: 't' });
  const ctx = e.internals.ctx;
  const self = ctx.session.userId;
  const kind = opts.kind ?? 'direct';
  const ops: StoreOp[] = [];
  const sharedKey = (await generateIdentity(false)).publicRaw; // a valid P-256 point; peers may share it in tests (contacts are keyed by user)
  const chats: Seeded['chats'] = [];
  for (let i = 0; i < n; i++) {
    const chatId = newUuid();
    const peer: ContactRecord = { userId: newUuid(), deviceId: newUuid(), identityPub: sharedKey, trust: 'verified', firstSeenAt: 1 };
    const chat: ChatRecord = { chatId, kind, state: 'active', role: 'member', createdAt: 1, joinedSeq: 0, serverLastSeq: 0, cursor: 0, readSeq: 0, lastActivityTs: 1000 + i, unread: 0, trustedUsers: [self, peer.userId], ...(kind === 'group' ? { name: 'G' + i } : {}) };
    const me: MemberRecord = { chatId, userId: self, deviceId: ctx.session.deviceId, identityPub: ctx.session.identityPub, role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    const pm: MemberRecord = { chatId, userId: peer.userId, deviceId: peer.deviceId, identityPub: peer.identityPub, role: 'member', joinedSeq: 0, deliveredSeq: 0, readSeq: 0, left: false };
    ops.push(put('chats', chat), put('members', me), put('members', pm), put('contacts', peer));
    ctx.chats.set(chatId, chat);
    ctx.members.set(chatId, new Map([[self, me], [peer.userId, pm]]));
    ctx.contacts.set(peer.userId, peer);
    chats.push({ chatId, peer });
  }
  for (let i = 0; i < ops.length; i += 400) await ctx.apply(ops.slice(i, i + 400));
  for (const { chatId, peer } of chats) {
    await ctx.keys.ensureSender(chatId);
    const st = (await ctx.keys.loadSender(chatId))!;
    st.distributed.add(peer.deviceId); // nothing left to distribute: the steady state (the start window closes once every recipient has the key)
    st.start = undefined;
    await ctx.apply([await ctx.keys.senderOp(chatId, st)]);
  }
  if (opts.start) {
    ctx.profsync.kickTrickle = () => {}; // the lazy profile push is not what these tests measure: it would write into every chat in the background
    await e.start();
    const end = Date.now() + 10_000;
    while (e.connectionState !== 'connected' || !ctx.msgs.ready()) {
      if (Date.now() > end) throw new Error('timeout: hello done');
      await sleep(5);
    }
    await (e as unknown as { frameMu: { run(k: string, f: () => Promise<void>): Promise<void> } }).frameMu.run('frames', async () => {}); // behind the pong's afterHello
    await ctx.locks.drain();
  }
  const wire = (m: MemberRecord) => ({ userId: m.userId, deviceId: m.deviceId, identityPub: b64(m.identityPub), role: m.role, joinedSeq: m.joinedSeq, deliveredSeq: m.deliveredSeq, readSeq: m.readSeq, left: m.left });
  return {
    e,
    be,
    store,
    chats,
    stateOf: (i) => {
      const { chatId } = chats[i]!;
      const ch = ctx.chats.get(chatId)!;
      return { chatId, kind: ch.kind, lastSeq: ch.serverLastSeq, joinedSeq: ch.joinedSeq, members: [...ctx.members.get(chatId)!.values()].map(wire) } as ChatStateBody;
    },
  };
}
