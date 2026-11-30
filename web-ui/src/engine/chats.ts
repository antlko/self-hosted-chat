/** Chats, members, invites, trust (verified / vouched / key change), leave and removal. */
import {
  type Bytes,
  decodeInvite,
  encodeInvite,
  fingerprint,
  inviteMatchesIdentity,
  joinProof,
  safetyNumber,
  safetyQrPayload,
  verifyJoinProof,
  verifySignedPrekey,
  ctEqual,
} from '../crypto';
import type { ChatStateBody, InviteInfo, WireBundle, WireMember } from '../api/types';
import { ApiError, EngineError } from './errors';
import { type ChatRecord, type ContactRecord, type MemberRecord, type StoreOp, type TrustLevel, del, put } from '../store/types';
import { outgoingStatus } from '../sync/status';
import type { Ctx } from './ctx';
import type { MemberAddBody } from './body';
import { dec, enc } from './text';
import type { ChatSummary, InvitePreview, MemberView, SafetyInfo } from './types';
import { b64, hex, isUuid, randomBytes, unb64, unhex, uuidToBytes } from './util';

interface InviteSecret {
  chatId: string;
  secret: string;
  expiresAt: number;
}
const inviteLabel = (idHex: string): string => `invite:${idHex}`;

function parseTime(t: string | number): number {
  return typeof t === 'number' ? t : Date.parse(t);
}

/** Key of an early vouch, or null when any part is not a lower-case uuid (server-supplied ids must never be able to forge or collide keys). */
const earlyKey = (chatId: string, userId: string, by: string): string | null => (isUuid(chatId) && isUuid(userId) && isUuid(by) ? `${chatId}:${userId}:${by}` : null);

export class ChatService {
  /** Vouches that arrived before we saw the member (userId -> {fp, by}); bounded. */
  /** Vouches that arrived before the server announced the member. Key: `chatId:userId:voucherUserId` (see earlyKey): a vouch is only ever used in the chat and by the inviter it was sent for. */
  private readonly earlyVouches = new Map<string, { fp: string; by: string }>();

  constructor(private readonly c: Ctx) {}

  // ---- loading ---------------------------------------------------------------------------------

  async loadState(): Promise<void> {
    const c = this.c;
    c.chats.clear();
    c.members.clear();
    c.contacts.clear();
    c.outbox.clear();
    c.drafts.clear();
    for (const ch of await c.store.listChats()) {
      c.chats.set(ch.chatId, ch);
      c.members.set(ch.chatId, new Map((await c.store.listMembers(ch.chatId)).map((m) => [m.userId, m])));
    }
    for (const ct of await c.store.listContacts()) c.contacts.set(ct.userId, ct);
    // Legacy chats without a trusted set: migrate to [self] + members whose contact is 'verified' (never trust-all).
    for (const ch of [...c.chats.values()]) {
      if (ch.trustedUsers) continue;
      const self = c.session.userId;
      const trusted = [self, ...[...(c.members.get(ch.chatId)?.values() ?? [])].filter((m) => m.userId !== self && c.contacts.get(m.userId)?.trust === 'verified').map((m) => m.userId)];
      const next = { ...ch, trustedUsers: trusted };
      await c.apply([put('chats', next)]);
      c.chats.set(ch.chatId, next);
    }
    for (const ob of await c.store.listOutbox()) c.outbox.set(ob.clientMsgId, ob);
    for (const d of await c.store.listDrafts()) c.drafts.set(d.chatId, d.text);
    this.earlyVouches.clear();
    const ev = await c.store.getSetting<[string, { fp: string; by: string }][]>('earlyVouches');
    for (const [k, v] of ev ?? []) { const [a, b, d, ...rest] = k.split(':'); if (rest.length === 0 && earlyKey(a!, b!, d!) === k && isUuid(v?.by) && v.by === d && typeof v.fp === 'string') this.earlyVouches.set(k, v); } // legacy keys (bare userId) are dropped: they were not bound to a chat or an inviter
    await c.archive.load(); // last: finishing an interrupted chat deletion needs everything above (chats, outbox, early vouches)
  }

  // ---- queries -----------------------------------------------------------------------------------

  blockedBy(chatId: string): string[] {
    const out: string[] = [];
    for (const m of this.c.activeMembers(chatId)) if (m.userId !== this.c.session.userId && this.c.contacts.get(m.userId)?.pendingChange) out.push(m.userId);
    return out;
  }

  private chatsWithUser(userId: string): string[] {
    const out: string[] = [];
    for (const [chatId, ms] of this.c.members) if (ms.get(userId) && !ms.get(userId)!.left && this.c.chats.get(chatId)?.state === 'active') out.push(chatId);
    return out;
  }

  summary(chatId: string): ChatSummary | undefined {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) return undefined;
    const members = [...(c.members.get(chatId)?.values() ?? [])];
    const self = c.session.userId;
    const views: MemberView[] = members.map((m) => {
      const ct = c.contacts.get(m.userId);
      return { userId: m.userId, deviceId: m.deviceId, name: m.userId === self ? undefined : ct?.name, avatar: m.userId === self ? undefined : ct?.avatar, role: m.role, left: m.left, self: m.userId === self, trust: m.userId === self ? 'self' : (ct?.trust ?? 'unverified'), keyChanged: !!ct?.pendingChange, newMemberPending: m.userId !== self && !m.left && (ct?.trust === 'awaiting' || !this.isChatTrusted(chatId, m.userId)) };
    });
    const others = views.filter((v) => !v.self && !v.left);
    let title: string | null;
    if (chat.kind === 'group') title = chat.name ?? (others.map((o) => o.name).filter(Boolean).join(', ') || null);
    else title = others[0]?.name ?? null;
    const lp = chat.lastPreview;
    return {
      chatId,
      kind: chat.kind,
      state: chat.state,
      name: chat.name ?? null,
      title,
      avatar: chat.kind === 'direct' ? others[0]?.avatar : undefined,
      role: chat.role,
      unread: chat.unread,
      lastActivityTs: chat.lastActivityTs,
      lastMessage: lp ? { kind: lp.kind, preview: lp.text, ts: lp.ts, outgoing: lp.outgoing, status: lp.outgoing ? outgoingStatus(lp.seq, members, self, lp.seq === null ? this.outboxStateFor(chatId) : undefined) : undefined } : null,
      members: views,
      waitingForJoin: others.length === 0 && chat.state === 'active',
      blockedBy: this.blockedBy(chatId),
      syncStalled: c.msgs.isStalled(chatId),
      draft: c.drafts.get(chatId) ?? '',
      archived: chat.state === 'active' && c.archive.isArchived(chatId),
    };
  }

  private outboxStateFor(chatId: string): 'pending' | 'failed' {
    let st: 'pending' | 'failed' = 'pending';
    for (const o of this.c.outbox.values()) if (o.chatId === chatId) st = o.state;
    return st;
  }

  list(): ChatSummary[] {
    return [...this.c.chats.keys()]
      .map((id) => this.summary(id)!)
      .sort((a, b) => b.lastActivityTs - a.lastActivityTs || (a.chatId < b.chatId ? -1 : 1));
  }

  // ---- create / invite / join --------------------------------------------------------------------

  async createChat(kind: 'direct' | 'group', name?: string): Promise<string> {
    const c = this.c;
    if (name !== undefined && (name.length === 0 || name.length > 200)) throw new EngineError('BAD_ARGUMENT', 'bad group name');
    if (kind === 'direct' && name) throw new EngineError('BAD_ARGUMENT', 'direct chats have no name');
    const resp = await this.rest(() => c.api.createChat(kind));
    const now = c.now();
    const chatId = resp.chatId;
    // Under the chat lock: a chat_state for this brand-new chat may be applied concurrently (hello burst) and must not clobber the name.
    await c.locks.run(chatId, async () => {
      const prev = c.chats.get(chatId);
      const chat: ChatRecord = prev ? { ...prev, name, role: 'admin', trustedUsers: prev.trustedUsers ?? [c.session.userId] } : { chatId, kind, state: 'active', role: 'admin', createdAt: now, joinedSeq: 0, serverLastSeq: 0, cursor: 0, readSeq: 0, name, lastActivityTs: now, unread: 0, trustedUsers: [c.session.userId] };
      const me = c.members.get(chatId)?.get(c.session.userId) ?? this.selfMember(chatId, 'admin', 0);
      await c.apply([put('chats', chat), put('members', me)]);
      c.chats.set(chatId, chat);
      const ms = c.members.get(chatId) ?? new Map<string, MemberRecord>();
      ms.set(me.userId, me);
      c.members.set(chatId, ms);
    });
    await c.keys.ensureSender(chatId);
    c.emitChats(chatId);
    return chatId;
  }

  private selfMember(chatId: string, role: 'admin' | 'member', joinedSeq: number): MemberRecord {
    const s = this.c.session;
    return { chatId, userId: s.userId, deviceId: s.deviceId, identityPub: s.identityPub, role, joinedSeq, deliveredSeq: joinedSeq, readSeq: joinedSeq, left: false };
  }

  async createInvite(chatId: string, expiresInSec?: number): Promise<{ code: string; inviteId: string; expiresAt: number }> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND', 'unknown chat');
    if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
    if (chat.kind !== 'group' && chat.role !== 'admin') throw new EngineError('NOT_ADMIN'); // direct: creator only; group: every active member (the server decides)
    const id = randomBytes(16);
    const secret = randomBytes(16);
    const resp = await this.rest(() => c.api.createInvite(b64(id), chatId, expiresInSec));
    const expiresAt = parseTime(resp.expiresAt);
    const rec: InviteSecret = { chatId, secret: b64(secret), expiresAt };
    const blob = await c.session.seal(inviteLabel(hex(id)), enc.encode(JSON.stringify(rec)));
    await c.apply([put('secrets', { key: inviteLabel(hex(id)), blob })]);
    const code = encodeInvite({ inviteId: id, secret, fpPrefix: c.session.fingerprint.slice(0, 16) });
    return { code, inviteId: b64(id), expiresAt };
  }

  /** Revoke an invite on the server and forget its secret locally. */
  async revokeInvite(code: string): Promise<void> {
    const inv = this.parseCode(code);
    await this.rest(() => this.c.api.deleteInvite(b64(inv.inviteId)));
    await this.c.apply([del('secrets', inviteLabel(hex(inv.inviteId)))]);
  }

  private parseCode(code: string): ReturnType<typeof decodeInvite> {
    try {
      return decodeInvite(code.trim());
    } catch {
      throw new EngineError('BAD_INVITE', 'malformed invite code');
    }
  }

  /**
   * Looks the invite up (unauthenticated) and enforces the fingerprint-prefix check: the inviter's identity key must
   * hash to the prefix inside the code. A mismatch is a HARD STOP (INVITE_FP_MISMATCH): nothing is registered or joined.
   */
  async previewInvite(code: string): Promise<InvitePreview & { info: InviteInfo }> {
    const inv = this.parseCode(code);
    let info: InviteInfo;
    try {
      info = await this.c.api.getInvite(b64(inv.inviteId));
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.isNetwork) throw new EngineError('OFFLINE');
        if (e.status === 404 || e.status === 400) throw new EngineError('INVITE_INVALID');
        throw new EngineError('SERVER', `invite lookup failed (${e.code})`);
      }
      throw e;
    }
    let ik: Bytes;
    try {
      ik = unb64(info.inviter.identityPub);
    } catch {
      throw new EngineError('SERVER', 'bad inviter bundle');
    }
    if (!(await inviteMatchesIdentity(inv, ik))) throw new EngineError('INVITE_FP_MISMATCH', 'inviter key does not match the invite fingerprint');
    const sp = info.inviter.spk;
    if (!(await verifySignedPrekey(ik, uuidToBytes(info.inviter.deviceId), sp.keyId, unb64(sp.pub), unb64(sp.sig)))) {
      throw new EngineError('INVITE_FP_MISMATCH', 'inviter prekey signature invalid');
    }
    return { inviteId: b64(inv.inviteId), kind: info.kind, chatKind: info.chatKind ?? null, expiresAt: info.expiresAt, inviterFingerprint: hex(await fingerprint(ik)), info };
  }

  /** Join the chat behind an invite (session must be registered). */
  async joinWithInvite(code: string, preview?: { info: InviteInfo }): Promise<string> {
    const c = this.c;
    const inv = this.parseCode(code);
    const info = (preview ?? (await this.previewInvite(code))).info;
    if (info.kind !== 'chat' || !info.chatId) throw new EngineError('BAD_ARGUMENT', 'not a chat invite');
    const chatId = info.chatId;
    const proof = await joinProof(inv.secret, inv.inviteId, uuidToBytes(chatId), c.session.fingerprint);
    let resp;
    try {
      resp = await c.api.joinInvite(b64(inv.inviteId), b64(proof));
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.isNetwork) throw new EngineError('OFFLINE');
        if (e.code === 'already_member') throw new EngineError('ALREADY_MEMBER');
        if (e.code === 'chat_full') throw new EngineError('CHAT_FULL');
        if (e.code === 'invite_invalid') throw new EngineError('INVITE_INVALID');
        throw new EngineError('SERVER', `join failed (${e.code})`);
      }
      throw e;
    }
    const ik = unb64(info.inviter.identityPub);
    if (!ctEqual(unb64(resp.inviter.identityPub), ik) || resp.inviter.userId !== info.inviter.userId) throw new EngineError('INVITE_FP_MISMATCH', 'inviter changed during join');
    // The inviter is trusted by the fingerprint check: pin as verified BEFORE the member list is evaluated.
    const pinned: ContactRecord = { userId: info.inviter.userId, deviceId: info.inviter.deviceId, identityPub: ik, trust: 'verified', firstSeenAt: c.now(), spk: { keyId: info.inviter.spk.keyId, pub: unb64(info.inviter.spk.pub), sig: unb64(info.inviter.spk.sig), fetchedAt: c.now() } };
    c.contacts.set(pinned.userId, pinned);
    await c.apply([put('contacts', pinned)]);
    await c.archive.allowRejoin(resp.chat.chatId); // an explicit join with a fresh invite beats the local deletion marker
    await this.applyChatState(resp.chat, { trusted: [info.inviter.userId] });
    await c.keys.ensureSender(chatId);
    await c.keys.distribute(chatId);
    await c.msgs.sendProfile(chatId);
    return chatId;
  }

  // ---- server state ------------------------------------------------------------------------------

  private toMember(chatId: string, w: WireMember, lastSeq: number): MemberRecord {
    return {
      chatId,
      userId: w.userId,
      deviceId: w.deviceId,
      identityPub: unb64(w.identityPub),
      role: w.role,
      joinedSeq: w.joinedSeq,
      deliveredSeq: Math.min(Math.max(0, w.deliveredSeq), lastSeq),
      readSeq: Math.min(Math.max(0, w.readSeq), lastSeq),
      left: !!w.left,
      joinProof: w.joinProof ? unb64(w.joinProof) : undefined,
      invitedBy: w.invitedBy,
    };
  }

  /** chat_state frame / join response: authoritative member list and cursors. */
  async applyChatState(body: ChatStateBody, opts: { trusted?: string[] } = {}): Promise<void> {
    const c = this.c;
    const self = c.session.userId;
    const sane = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
    if (!sane(body.lastSeq) || !sane(body.joinedSeq) || body.joinedSeq > body.lastSeq || !Array.isArray(body.members) || body.members.some((m) => !sane(m.joinedSeq) || m.joinedSeq > body.lastSeq)) {
      c.events.emit('error', { code: 'BAD_CHAT_STATE', message: 'ignored a chat_state with inconsistent sequence numbers', chatId: body.chatId });
      return;
    }
    if (c.archive.isDeleted(body.chatId)) return; // deleted on this device: the server's frames must not bring it back
    const departed: string[] = [];
    const toEvaluate: MemberRecord[] = [];
    await c.locks.run(body.chatId, async () => {
      const mine = body.members.find((m) => m.userId === self);
      if (!mine) return;
      const prev = c.chats.get(body.chatId);
      if (prev && prev.kind !== body.kind) {
        // The kind of an existing chat never changes (a hostile server must not turn a direct chat into a group or back).
        c.events.emit('error', { code: 'BAD_CHAT_STATE', message: 'ignored a chat_state that changes the chat kind', chatId: body.chatId });
        return;
      }
      const now = c.now();
      const chat: ChatRecord = prev
        ? { ...prev, kind: body.kind, role: mine.role, serverLastSeq: Math.max(prev.serverLastSeq, body.lastSeq), trustedUsers: opts.trusted ? [...new Set([...(prev.trustedUsers ?? []), ...opts.trusted])] : (prev.trustedUsers ?? [self]) }
        : { chatId: body.chatId, kind: body.kind, state: 'active', role: mine.role, createdAt: now, joinedSeq: body.joinedSeq, serverLastSeq: body.lastSeq, cursor: body.joinedSeq, readSeq: Math.min(mine.readSeq, body.lastSeq), lastActivityTs: now, unread: 0, trustedUsers: [self, ...(opts.trusted ?? [])] };
      if (prev && prev.state !== 'active') {
        // rejoined through a new invite: history before the new joinedSeq is not available
        chat.state = 'active';
        chat.joinedSeq = body.joinedSeq;
        chat.cursor = Math.max(prev.cursor, body.joinedSeq);
      }
      chat.joinedSeq = Math.max(chat.joinedSeq, body.joinedSeq);
      chat.cursor = Math.max(chat.cursor, chat.joinedSeq);
      chat.readSeq = Math.max(chat.readSeq, Math.min(mine.readSeq, body.lastSeq));
      const prevMembers = c.members.get(body.chatId) ?? new Map<string, MemberRecord>();
      const next = new Map<string, MemberRecord>();
      const ops: StoreOp[] = [put('chats', chat)];
      for (const w of body.members) {
        const m = this.toMember(body.chatId, w, body.lastSeq);
        const old = prevMembers.get(m.userId);
        if (m.userId === self) {
          m.deliveredSeq = Math.max(m.deliveredSeq, 0);
        }
        if (old && !old.left && m.left && m.userId !== self) departed.push(m.userId);
        next.set(m.userId, m);
        ops.push(put('members', m));
        if (m.userId !== self && !m.left) toEvaluate.push(m);
      }
      await c.apply(ops);
      c.chats.set(chat.chatId, chat);
      c.members.set(chat.chatId, next);
    });
    c.msgs.noteChatState(body.chatId);
    for (const m of toEvaluate) await this.evaluateMember(body.chatId, m);
    for (const u of departed) await this.onDeparted(body.chatId, u, 'removed');
    c.emitChats(body.chatId);
    await c.keys.distribute(body.chatId);
    await c.msgs.retryPending(body.chatId);
    await c.keys.drainHeld();
    c.msgs.afterChatState(body.chatId);
  }

  /** `member` frame. */
  async onMemberFrame(f: { chatId: string; op: 'join' | 'leave' | 'removed' | 'promoted'; userId: string; deviceBundle?: WireBundle; joinProof?: string; invitedBy?: string }): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(f.chatId);
    if (!chat) return;
    const self = c.session.userId;
    if (f.op === 'join') {
      if (!f.deviceBundle || f.userId === self) return;
      let ik: Bytes;
      try {
        ik = unb64(f.deviceBundle.identityPub);
      } catch {
        return;
      }
      const m: MemberRecord = {
        chatId: f.chatId,
        userId: f.userId,
        deviceId: f.deviceBundle.deviceId,
        identityPub: ik,
        role: 'member',
        // The frame does not carry joinedSeq; the highest seq we know is the best local estimate until the next chat_state.
        joinedSeq: chat.serverLastSeq,
        deliveredSeq: chat.serverLastSeq,
        readSeq: chat.serverLastSeq,
        left: false,
        joinProof: f.joinProof ? unb64(f.joinProof) : undefined,
        invitedBy: f.invitedBy,
      };
      await c.locks.run(f.chatId, async () => {
        await c.apply([put('members', m)]);
        c.members.get(f.chatId)?.set(m.userId, m);
      });
      await this.evaluateMember(f.chatId, m, f.deviceBundle);
      c.emitChats(f.chatId);
      return;
    }
    if (f.op === 'promoted') {
      await c.locks.run(f.chatId, async () => {
        const m = c.members.get(f.chatId)?.get(f.userId);
        if (!m) return;
        const nm = { ...m, role: 'admin' as const };
        const ops: StoreOp[] = [put('members', nm)];
        if (f.userId === self) {
          const nc = { ...chat, role: 'admin' as const };
          ops.push(put('chats', nc));
          c.chats.set(f.chatId, nc);
        }
        await c.apply(ops);
        c.members.get(f.chatId)!.set(f.userId, nm);
      });
      c.emitChats(f.chatId);
      return;
    }
    // leave | removed
    if (f.userId === self) {
      await this.markClosed(f.chatId, f.op === 'removed' ? 'removed' : 'left');
      return;
    }
    const m = c.members.get(f.chatId)?.get(f.userId);
    if (!m || m.left) return;
    await c.locks.run(f.chatId, async () => {
      const nm = { ...m, left: true };
      await c.apply([put('members', nm)]);
      c.members.get(f.chatId)!.set(f.userId, nm);
    });
    await this.onDeparted(f.chatId, f.userId, f.op);
    c.emitChats(f.chatId);
  }

  /** Someone else left or was removed: mandatory sender-key rotation, redistribution to the remaining members. */
  private async onDeparted(chatId: string, _userId: string, op: 'leave' | 'removed'): Promise<void> {
    await this.c.keys.rotateNow(chatId, op === 'leave' ? 'leave' : 'removal');
  }

  /** I am no longer a member (removed by the admin, left, or the server says not_member). */
  async markClosed(chatId: string, state: 'removed' | 'left'): Promise<void> {
    const c = this.c;
    let changed = false;
    await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat || chat.state !== 'active') return;
      const nc = { ...chat, state };
      const ops: StoreOp[] = [put('chats', nc)];
      const failed = [...c.outbox.values()].filter((o) => o.chatId === chatId);
      for (const o of failed) {
        const f = { ...o, state: 'failed' as const, failure: 'not_member' };
        ops.push(put('outbox', f));
      }
      await c.apply(ops);
      c.chats.set(chatId, nc);
      for (const o of failed) c.outbox.set(o.clientMsgId, { ...o, state: 'failed', failure: 'not_member' });
      changed = true;
    });
    if (!changed) return;
    await this.pruneEarly(chatId);
    c.emitChats(chatId);
    c.events.emit('messages', { chatId, change: 'updated', seqs: [], clientMsgIds: [] });
    if (state === 'removed') c.events.emit('removed', { chatId });
  }

  /** Forget the early vouches of a chat we are no longer in (a verified member must not keep slots forever). */
  async pruneEarly(chatId: string): Promise<void> {
    const stale = [...this.earlyVouches.keys()].filter((k) => k.startsWith(`${chatId}:`));
    if (!stale.length) return;
    for (const k of stale) this.earlyVouches.delete(k);
    await this.saveEarly();
  }

  async leaveChat(chatId: string): Promise<void> {
    const chat = this.c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND');
    if (chat.state !== 'active') return;
    await this.rest(() => this.c.api.leaveChat(chatId));
    await this.markClosed(chatId, 'left');
  }

  async removeMember(chatId: string, userId: string): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND');
    if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
    if (chat.kind !== 'group') throw new EngineError('NOT_GROUP');
    if (chat.role !== 'admin') throw new EngineError('NOT_ADMIN');
    const m = c.members.get(chatId)?.get(userId);
    if (!m || m.left || userId === c.session.userId) throw new EngineError('NOT_FOUND', 'no such active member');
    await this.rest(() => c.api.removeMember(chatId, userId));
    await c.locks.run(chatId, async () => {
      const nm = { ...m, left: true };
      await c.apply([put('members', nm)]);
      c.members.get(chatId)!.set(userId, nm);
    });
    await this.onDeparted(chatId, userId, 'removed');
    c.emitChats(chatId);
  }

  private async rest<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.isNetwork) throw new EngineError('OFFLINE');
        if (e.status === 401) throw new EngineError('AUTH');
        if (e.status === 403) throw new EngineError('NOT_ADMIN', e.code);
        if (e.status === 404) throw new EngineError('NOT_FOUND', e.code);
        if (e.code === 'not_group') throw new EngineError('NOT_GROUP');
        throw new EngineError('SERVER', `request failed (${e.code})`, { code: e.code });
      }
      throw e;
    }
  }

  // ---- trust -------------------------------------------------------------------------------------

  private async setContact(next: ContactRecord): Promise<void> {
    this.c.contacts.set(next.userId, next);
    await this.c.apply([put('contacts', next)]);
  }

  /** Is this user a trusted member OF THIS CHAT (as opposed to merely announced by the server)? Records always carry the set (legacy ones are migrated on load). */
  isChatTrusted(chatId: string, userId: string): boolean {
    const chat = this.c.chats.get(chatId);
    if (!chat) return false;
    return userId === this.c.session.userId || !!chat.trustedUsers?.includes(userId);
  }

  /** Returns true if the user was newly added to the chat's trusted set. */
  private async trustInChat(chatId: string, userId: string): Promise<boolean> {
    const c = this.c;
    let added = false;
    await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat || chat.trustedUsers?.includes(userId)) return;
      const next = { ...chat, trustedUsers: [...(chat.trustedUsers ?? [c.session.userId]), userId] };
      await c.apply([put('chats', next)]);
      c.chats.set(chatId, next);
      added = true;
    });
    return added;
  }

  private readonly pendingAnnounced = new Set<string>();

  /**
   * Trust decision for a member the server announced. Two layers: the CONTACT (is this key authentic: proof / vouch / user) and
   * the CHAT membership (is this user allowed to receive our sender key in THIS chat). A member that is not already in the chat's
   * trusted set starts 'awaiting' - including known contacts added to a different group and any third member of a direct chat - and
   * becomes trusted only through our own join-proof check, a vouch by a verified signer, or acceptMember().
   * Also detects identity-key changes of known contacts (blocks sending until acceptKeyChange).
   */
  async evaluateMember(chatId: string, m: MemberRecord, bundle?: WireBundle): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat || m.userId === c.session.userId || m.left) return;
    const fpHex = hex(await fingerprint(m.identityPub));
    let existing = c.contacts.get(m.userId);
    const proofClaimed = m.invitedBy === c.session.userId && !!m.joinProof;
    const proofOk = proofClaimed && (await this.proofMatches(chatId, m));
    if (!existing) {
      const early = this.earlyFor(chatId, m);
      const earlyOk = !!early && early.fp === fpHex;
      let trust: TrustLevel = 'awaiting';
      if (proofOk) trust = 'verified';
      else if (proofClaimed && (await this.hasInvites(chatId))) trust = 'rejected';
      else if (earlyOk) trust = 'vouched';
      const ct: ContactRecord = { userId: m.userId, deviceId: m.deviceId, identityPub: m.identityPub, trust, firstSeenAt: c.now() };
      await this.setContact(ct);
      if (bundle) await c.keys.acceptBundle(m.userId, bundle);
      if (trust === 'rejected') c.events.emit('error', { code: 'JOIN_PROOF_INVALID', message: 'a new member presented an invalid join proof', chatId });
      existing = ct;
    } else {
      const same = existing.deviceId === m.deviceId && ctEqual(existing.identityPub, m.identityPub);
      if (!same) {
        if (existing.pendingChange && existing.pendingChange.deviceId === m.deviceId && ctEqual(existing.pendingChange.identityPub, m.identityPub)) return;
        await this.setContact({ ...existing, pendingChange: { identityPub: m.identityPub, deviceId: m.deviceId, detectedAt: c.now() } });
        c.events.emit('keyChange', { userId: m.userId, chatIds: this.chatsWithUser(m.userId) });
        c.emitChats(...this.chatsWithUser(m.userId));
        return;
      }
      if (existing.pendingChange) existing = { ...existing, pendingChange: undefined }; // server reverted to the pinned key
      if (proofOk && existing.trust === 'awaiting') existing = { ...existing, trust: 'verified' };
      if (existing !== c.contacts.get(m.userId)) await this.setContact(existing);
      if (bundle) await c.keys.acceptBundle(m.userId, bundle);
    }
    // ---- chat-level membership ----
    if (this.isChatTrusted(chatId, m.userId)) return;
    const early = this.earlyFor(chatId, m);
    const earlyOk = !!early && early.fp === fpHex && existing.trust !== 'rejected';
    if (earlyOk) {
      this.earlyVouches.delete(earlyKey(chatId, m.userId, early!.by)!);
      await this.saveEarly();
    }
    if (proofOk || earlyOk) {
      if (earlyOk && existing.trust === 'awaiting') await this.setContact({ ...existing, trust: 'vouched' });
      if (await this.trustInChat(chatId, m.userId)) await this.onAccepted(chatId, m.userId, proofOk ? 'proof' : 'vouch');
      return;
    }
    const k = `${chatId}:${m.userId}`;
    if (!this.pendingAnnounced.has(k)) {
      this.pendingAnnounced.add(k);
      c.events.emit('newMemberPending', { chatId, userId: m.userId });
    }
    c.emitChats(chatId);
  }

  /**
   * The early vouch usable for this announced member: only one sent in THIS chat by the member the server says invited it (`invitedBy`),
   * who must still be an active member and a verified contact of ours.
   */
  private earlyFor(chatId: string, m: MemberRecord): { fp: string; by: string } | undefined {
    if (!m.invitedBy) return undefined;
    const key = earlyKey(chatId, m.userId, m.invitedBy);
    const early = key ? this.earlyVouches.get(key) : undefined;
    const by = this.c.members.get(chatId)?.get(m.invitedBy);
    if (!early || !by || by.left || this.c.contacts.get(m.invitedBy)?.trust !== 'verified') return undefined;
    return early;
  }

  /** Ops deleting the stored join-proof secrets (`invite:<id>`) of a chat (local erase of the chat). */
  async inviteSecretOps(chatId: string): Promise<StoreOp[]> {
    return (await this.inviteSecrets(chatId)).map((s) => del('secrets', `invite:${hex(s.id)}`));
  }

  private async hasInvites(chatId: string): Promise<boolean> {
    return (await this.inviteSecrets(chatId)).length > 0;
  }

  private async inviteSecrets(chatId: string): Promise<{ id: Bytes; secret: Bytes }[]> {
    const out: { id: Bytes; secret: Bytes }[] = [];
    for (const key of await this.c.store.listSecretKeys('invite:')) {
      const rec = await this.c.store.getSecret(key);
      if (!rec) continue;
      try {
        const j = JSON.parse(dec.decode(await this.c.session.open(key, rec.blob))) as InviteSecret;
        if (j.chatId === chatId) out.push({ id: unhex(key.slice(7)), secret: unb64(j.secret) });
      } catch {
        /* unreadable record: ignore */
      }
    }
    return out;
  }

  private async proofMatches(chatId: string, m: MemberRecord): Promise<boolean> {
    if (!m.joinProof) return false;
    const fp = await fingerprint(m.identityPub);
    for (const inv of await this.inviteSecrets(chatId)) {
      if (await verifyJoinProof(m.joinProof, inv.secret, inv.id, uuidToBytes(chatId), fp)) return true;
    }
    return false;
  }

  /** A member just became trusted: give them our key, retry anything waiting on them, and (as inviter) vouch. */
  private async onAccepted(chatId: string, userId: string, how: 'proof' | 'vouch' | 'tofu'): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) return;
    const m = c.members.get(chatId)?.get(userId);
    await c.keys.distribute(chatId);
    await c.msgs.retryPending(chatId);
    await c.keys.drainHeld();
    if (how === 'tofu' || !m) return;
    if (how === 'proof' && chat.kind === 'group') {
      const fp = hex(await fingerprint(m.identityPub));
      const others: { userId: string; deviceId: string; fp: string }[] = [];
      for (const o of c.activeMembers(chatId)) {
        const oc = c.contacts.get(o.userId);
        if (o.userId === userId || o.userId === c.session.userId || !oc || oc.pendingChange || !['verified', 'vouched', 'unverified'].includes(oc.trust)) continue;
        others.push({ userId: o.userId, deviceId: oc.deviceId, fp: hex(await fingerprint(oc.identityPub)) });
      }
      await c.msgs.enqueueInternal(chatId, { v: 1, t: 'member_add', userId, deviceId: m.deviceId, fp, ...(others.length ? { others } : {}) });
    }
    if (chat.kind === 'group' && chat.name && how === 'proof') await c.msgs.enqueueInternal(chatId, { v: 1, t: 'meta', op: 'name', name: chat.name });
    await c.msgs.sendProfile(chatId);
  }

  private async saveEarly(): Promise<void> {
    await this.c.apply([put('settings', { key: 'earlyVouches', value: [...this.earlyVouches.entries()] })]);
  }

  /**
   * A decrypted `member_add`. The signer (envelope signature already verified against its pinned key) may be ANY member, not only the
   * admin, but only if all of these hold: the chat is a group; the signer is an ACTIVE member of it and a contact at trust level
   * 'verified' (fingerprint-prefix invite, join proof, or manual safety-number verification); roles claimed by the server are never used.
   * For the vouched member (`userId`): the server must say THE SIGNER invited it (`invitedBy`, set from the invite's creator on join),
   * it must be an active member, and its announced key must match the vouched fingerprint. `others` (existing members the joiner cannot
   * authenticate itself) count only if the signer is OUR OWN inviter. A signer cannot vouch for itself or for us. A vouch never changes roles.
   */
  async handleVouch(chatId: string, senderUserId: string, body: MemberAddBody): Promise<void> {
    const c = this.c;
    const signer = c.members.get(chatId)?.get(senderUserId);
    if (c.chats.get(chatId)?.kind !== 'group' || c.contacts.get(senderUserId)?.trust !== 'verified' || !signer || signer.left) return;
    const ownInviter = c.members.get(chatId)?.get(c.session.userId)?.invitedBy === senderUserId;
    const list: { userId: string; deviceId: string; fp: string; primary: boolean }[] = [{ userId: body.userId, deviceId: body.deviceId, fp: body.fp, primary: true }];
    if (ownInviter) for (const o of body.others ?? []) list.push({ ...o, primary: false });
    for (const v of list) {
      if (v.userId === c.session.userId || v.userId === senderUserId) continue;
      await this.vouchOne(chatId, senderUserId, v, v.primary);
    }
    c.emitChats(chatId);
  }

  private async vouchOne(chatId: string, by: string, v: { userId: string; deviceId: string; fp: string }, primary: boolean): Promise<void> {
    const c = this.c;
    const target = c.members.get(chatId)?.get(v.userId);
    if (!target) {
      // Only the primary (joined) member can be early: `others` already are members when we hold their vouch. Capped overall and per voucher.
      const key = earlyKey(chatId, v.userId, by);
      if (key && primary && this.earlyVouches.size < 200 && [...this.earlyVouches.values()].filter((e) => e.by === by).length < 20) {
        this.earlyVouches.set(key, { fp: v.fp, by });
        await this.saveEarly();
      }
      return;
    }
    if (target.left || (primary && target.invitedBy !== by)) return; // nobody invites through someone else's invite
    const fpHex = hex(await fingerprint(target.identityPub));
    const ct = c.contacts.get(v.userId);
    if (target.deviceId !== v.deviceId || fpHex !== v.fp) {
      if (ct && ct.trust !== 'verified') {
        await this.setContact({ ...ct, trust: 'rejected' });
        c.events.emit('error', { code: 'VOUCH_MISMATCH', message: 'the key announced by the server does not match the inviter vouch', chatId });
      }
      return;
    }
    if (!ct) await this.setContact({ userId: v.userId, deviceId: target.deviceId, identityPub: target.identityPub, trust: 'vouched', firstSeenAt: c.now() });
    else if (ct.pendingChange || ct.trust === 'rejected' || !ctEqual(ct.identityPub, target.identityPub)) return;
    else if (ct.trust === 'awaiting' || ct.trust === 'unverified') await this.setContact({ ...ct, trust: 'vouched' });
    if (await this.trustInChat(chatId, v.userId)) await this.onAccepted(chatId, v.userId, 'vouch');
  }

  /** The user explicitly trusts a member nobody vouched for (also a known contact the server added, or a third member of a direct chat). */
  async acceptMember(chatId: string, userId: string): Promise<void> {
    const c = this.c;
    const ct = c.contacts.get(userId);
    if (!c.members.get(chatId)?.get(userId) || !ct) throw new EngineError('NOT_FOUND', 'unknown member');
    if (ct.pendingChange) throw new EngineError('BAD_ARGUMENT', 'use acceptKeyChange');
    if (ct.trust === 'awaiting' || ct.trust === 'rejected') await this.setContact({ ...ct, trust: 'unverified' });
    if (await this.trustInChat(chatId, userId)) await this.onAccepted(chatId, userId, 'tofu');
    c.emitChats(...this.chatsWithUser(userId));
  }

  applyMeta(chatId: string, senderUserId: string, name: string): Promise<void> {
    const c = this.c;
    return c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat || chat.kind !== 'group' || c.contacts.get(senderUserId)?.trust !== 'verified' || chat.name === name) return;
      // The name is first set by a verified member (our inviter hands it to us); changing an existing name is the group admin's (server role) alone.
      if (chat.name && c.members.get(chatId)?.get(senderUserId)?.role !== 'admin') return;
      const nc = { ...chat, name };
      await c.apply([put('chats', nc)]);
      c.chats.set(chatId, nc);
      c.emitChats(chatId);
    });
  }

  /**
   * `userId` is the AUTHENTICATED sender (resolved from the verified envelope's device), never a field of the body.
   * `avatar`: undefined = not announced / dropped as invalid (keep the stored one), '' = removed, else a validated base64 JPEG.
   */
  async applyProfile(userId: string, name: string, avatar?: string): Promise<void> {
    const ct = this.c.contacts.get(userId);
    if (!ct) return;
    const nextAvatar = avatar === undefined ? ct.avatar : avatar === '' ? undefined : avatar;
    if (ct.name === name && ct.avatar === nextAvatar) return;
    const next = { ...ct, name };
    if (nextAvatar === undefined) delete next.avatar;
    else next.avatar = nextAvatar;
    await this.setContact(next);
    this.c.emitChats(...this.chatsWithUser(userId));
    if (ct.avatar !== nextAvatar) this.c.events.emit('profile', { userIds: [userId] });
  }

  /** Accept the announced key: it becomes the pinned key at level 'unverified'; our sender keys rotate and are redistributed. */
  async acceptKeyChange(userId: string): Promise<void> {
    const c = this.c;
    const ct = c.contacts.get(userId);
    if (!ct?.pendingChange) throw new EngineError('BAD_ARGUMENT', 'no pending key change');
    const p = ct.pendingChange;
    const chatIds = this.chatsWithUser(userId);
    await this.setContact({ userId, deviceId: p.deviceId, identityPub: p.identityPub, trust: 'unverified', name: ct.name, avatar: ct.avatar, firstSeenAt: ct.firstSeenAt });
    await c.keys.ensureBundle(userId, true);
    for (const chatId of chatIds) {
      await c.keys.rotateNow(chatId, 'key-change');
      await c.msgs.retryPending(chatId);
    }
    await c.keys.drainHeld();
    c.emitChats(...chatIds);
    c.msgs.kick();
  }

  /** Mark a contact verified (after the user compared the safety number, or `scannedQr` equals ours). */
  async verifyContact(userId: string, scannedQr?: string): Promise<boolean> {
    const ct = this.c.contacts.get(userId);
    if (!ct || ct.pendingChange) throw new EngineError('BAD_ARGUMENT', 'unknown contact or unaccepted key change');
    if (scannedQr !== undefined) {
      const mine = await safetyQrPayload(this.c.session.fingerprint, await fingerprint(ct.identityPub));
      if (!ctEqual(enc.encode(mine), enc.encode(scannedQr))) return false;
    }
    await this.setContact({ ...ct, trust: 'verified' });
    this.c.emitChats(...this.chatsWithUser(userId));
    return true;
  }

  async getSafetyNumber(userId: string): Promise<SafetyInfo> {
    const ct = this.c.contacts.get(userId);
    if (!ct) throw new EngineError('NOT_FOUND', 'unknown contact');
    const pending = ct.pendingChange;
    const peerFp = await fingerprint((pending ?? ct).identityPub);
    return {
      userId,
      digits: await safetyNumber(this.c.session.fingerprint, peerFp),
      qrPayload: await safetyQrPayload(this.c.session.fingerprint, peerFp),
      trust: ct.trust,
      forPendingKey: !!pending,
      fingerprint: hex(peerFp),
    };
  }
}
