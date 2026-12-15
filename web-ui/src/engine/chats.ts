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
  chainFrom,
  verifyLinkChain,
  MAX_LINKS,
  type LinkKind,
} from '../crypto';
import type { ChatStateBody, InviteInfo, WireBundle, WireLink, WireMember } from '../api/types';
import { ApiError, EngineError } from './errors';
import { type ChatRecord, type ContactRecord, type MemberRecord, type StoreOp, type TrustLevel, del, put } from '../store/types';
import { outgoingStatus } from '../sync/status';
import type { Ctx } from './ctx';
import { type MemberAddBody, isValidAvatar } from './body';
import { dec, enc } from './text';
import type { ChatSummary, InvitePreview, MemberView, SafetyInfo } from './types';
import { b64, hex, isUuid, randomBytes, unb64, unhex, uuidToBytes } from './util';
import { avatarKeyOf } from './profsync';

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

/** How far ahead of our own clock a message's server time may be before it is not believed for profile ordering. */
const PROFILE_TS_SKEW_MS = 10 * 60_000;

/** How long the key we pinned before a verified move still verifies the old device's messages that we have not pulled yet. */
const PRIOR_KEY_MS = 30 * 86_400_000;
/** Slack between the signed move time and the server time of the old device's last message. */
const PRIOR_SKEW_MS = 10 * 60_000;

/** Field-by-field equality of two persisted records (bytes by content, arrays element-wise, other values by ===): the keys of BOTH sides count, so a field added to the record later is compared too. */
function sameRec(a: object, b: object): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const eq = (p: unknown, q: unknown): boolean => {
    if (p === q) return true;
    if (p instanceof Uint8Array) return q instanceof Uint8Array && p.length === q.length && p.every((v, i) => v === q[i]);
    return Array.isArray(p) && Array.isArray(q) && p.length === q.length && p.every((v, i) => eq(v, q[i]));
  };
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!eq(x[k], y[k])) return false;
  return true;
}

export class ChatService {
  /** Vouches that arrived before we saw the member (userId -> {fp, by}); bounded. */
  /** Vouches that arrived before the server announced the member. Key: `chatId:userId:voucherUserId` (see earlyKey): a vouch is only ever used in the chat and by the inviter it was sent for. */
  private readonly earlyVouches = new Map<string, { fp: string; by: string }>();
  /** Chats the user is leaving right now (REST call in flight): a racing `not_member` must close them as 'left', not 'removed'. */
  private readonly leaving = new Set<string>();
  /** Chats whose parked messages were retried at least once this session (the first chat_state after a boot must look; an unchanged repeat need not). */
  private readonly retried = new Set<string>();

  constructor(private readonly c: Ctx) {}

  // ---- loading ---------------------------------------------------------------------------------

  async loadState(): Promise<void> {
    const c = this.c;
    c.chats.clear();
    c.members.clear();
    c.contacts.clear();
    c.outbox.clear();
    c.drafts.clear();
    this.retried.clear();
    const allMembers = await c.store.listAllMembers();
    for (const ch of await c.store.listChats()) {
      c.chats.set(ch.chatId, ch);
      c.members.set(ch.chatId, new Map((allMembers.get(ch.chatId) ?? []).map((m) => [m.userId, m])));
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
    await c.folders.load();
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

  /**
   * Summaries are cached per chat RECORD (weakly: a replaced or cleared record drops its entry, so nothing decrypted outlives a lock) and revalidated on every
   * read against exactly the inputs `build` uses: the chat record, each member record and its contact (all replaced, never mutated), the draft, the archive and
   * stalled flags and the outbox state of the preview. An unchanged chat returns the SAME object; a missed event can never leave a stale summary.
   */
  private readonly sums = new WeakMap<ChatRecord, { ms: MemberRecord[]; cts: (ContactRecord | undefined)[]; draft: string; arch: boolean; stalled: boolean; ob: string | undefined; out: ChatSummary }>();

  summary(chatId: string): ChatSummary | undefined {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) return undefined;
    const mm = c.members.get(chatId);
    const draft = c.drafts.get(chatId) ?? '';
    const arch = chat.state === 'active' && c.archive.isArchived(chatId);
    const stalled = c.msgs.isStalled(chatId);
    const lp = chat.lastPreview;
    const ob = lp?.outgoing && lp.seq === null ? this.outboxStateFor(chatId) : undefined;
    const e = this.sums.get(chat);
    if (e && e.draft === draft && e.arch === arch && e.stalled === stalled && e.ob === ob && e.ms.length === (mm?.size ?? 0)) {
      let i = 0;
      let same = true;
      for (const m of mm?.values() ?? []) {
        if (e.ms[i] !== m || e.cts[i] !== c.contacts.get(m.userId)) {
          same = false;
          break;
        }
        i++;
      }
      if (same) return e.out;
    }
    const ms = [...(mm?.values() ?? [])];
    const out = this.build(chatId, chat);
    this.sums.set(chat, { ms, cts: ms.map((m) => c.contacts.get(m.userId)), draft, arch, stalled, ob, out });
    return out;
  }

  private build(chatId: string, chat: ChatRecord): ChatSummary {
    const c = this.c;
    const members = [...(c.members.get(chatId)?.values() ?? [])];
    const self = c.session.userId;
    const views: MemberView[] = members.map((m) => {
      const ct = c.contacts.get(m.userId);
      const appInfo = m.userId !== self && ct?.app !== undefined ? { app: { tag: ct.app, ...(ct.appBuild !== undefined ? { build: ct.appBuild } : {}) } } : {};
      const photo = m.userId === self ? undefined : ct?.avatar;
      return { userId: m.userId, deviceId: m.deviceId, name: m.userId === self ? undefined : ct?.name, avatar: photo, ...(photo ? { avatarKey: ct!.avatarKey ?? avatarKeyOf(photo) } : {}), ...appInfo, role: m.role, left: m.left, self: m.userId === self, trust: m.userId === self ? 'self' : (ct?.trust ?? 'unverified'), keyChanged: !!ct?.pendingChange, newMemberPending: m.userId !== self && !m.left && (ct?.trust === 'awaiting' || !this.isChatTrusted(chatId, m.userId)) };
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
      avatar: chat.kind === 'direct' ? others[0]?.avatar : chat.photo,
      ...(chat.kind === 'direct' ? (others[0]?.avatarKey ? { avatarKey: others[0].avatarKey } : {}) : chat.photo ? { avatarKey: chat.photoKey ?? avatarKeyOf(chat.photo) } : {}),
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
      ...this.movedNotice(chat, others),
    };
  }

  /** The first member of an active chat with a verified move the user has not dismissed yet. */
  private movedNotice(chat: ChatRecord, others: MemberView[]): { moved?: { userId: string; kind: 'move' | 'recovery'; name?: string; verified: boolean } } {
    if (chat.state !== 'active') return {};
    for (const o of others) {
      const mv = this.c.contacts.get(o.userId)?.moved;
      if (mv && !mv.noticed) return { moved: { userId: o.userId, kind: mv.kind, name: o.name, verified: !!mv.wasVerified } };
    }
    return {};
  }

  private outboxStateFor(chatId: string): 'pending' | 'failed' {
    let st: 'pending' | 'failed' = 'pending';
    for (const o of this.c.outbox.chatItems(chatId)) st = o.state;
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
    const spk = { keyId: info.inviter.spk.keyId, pub: unb64(info.inviter.spk.pub), sig: unb64(info.inviter.spk.sig), fetchedAt: c.now() };
    const known = c.contacts.get(info.inviter.userId);
    // Same key and device as the contact we already hold (a second chat with the same inviter): MERGE, so the name, photo, profileTs, avatarKey,
    // firstSeenAt and a pending key-change warning survive. Trust is 'verified' either way (the fingerprint check above), as before.
    const pinned: ContactRecord =
      known && known.deviceId === info.inviter.deviceId && ctEqual(known.identityPub, ik)
        ? { ...known, trust: 'verified', spk }
        : { userId: info.inviter.userId, deviceId: info.inviter.deviceId, identityPub: ik, trust: 'verified', firstSeenAt: c.now(), spk };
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
    const toEvaluate: { m: MemberRecord; links?: WireLink[] }[] = [];
    let created = false;
    let unchanged = false;
    await c.locks.run(body.chatId, async () => {
      const mine = body.members.find((m) => m.userId === self);
      if (!mine) return;
      const prev = c.chats.get(body.chatId);
      created = !prev;
      if (prev && prev.kind !== body.kind) {
        // The kind of an existing chat never changes (a hostile server must not turn a direct chat into a group or back).
        c.events.emit('error', { code: 'BAD_CHAT_STATE', message: 'ignored a chat_state that changes the chat kind', chatId: body.chatId });
        return;
      }
      const now = c.now();
      const chat: ChatRecord = prev
        ? { ...prev, kind: body.kind, role: mine.role, serverLastSeq: Math.max(prev.serverLastSeq, body.lastSeq), trustedUsers: opts.trusted ? [...new Set([...(prev.trustedUsers ?? []), ...opts.trusted])] : (prev.trustedUsers ?? [self]) }
        : { chatId: body.chatId, kind: body.kind, state: 'active', role: mine.role, createdAt: now, joinedSeq: body.joinedSeq, serverLastSeq: body.lastSeq, cursor: c.session.restorePending ? body.lastSeq : body.joinedSeq, readSeq: Math.min(mine.readSeq, body.lastSeq), lastActivityTs: now, unread: 0, trustedUsers: [self, ...(opts.trusted ?? [])] };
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
        if (m.userId !== self && !m.left) toEvaluate.push({ m, links: w.links });
      }
      // Fast path: the server resent exactly what we hold (every hello does this for every chat). Nothing to write or evaluate, provided no member needs the
      // key-change / continuity / trust logic of evaluateMember (see `isSettled`): then the full path below would only rewrite equal rows.
      if (prev && sameRec(prev, chat) && next.size === prevMembers.size && [...next].every(([u, m]) => { const o = prevMembers.get(u); return !!o && sameRec(o, m); }) && toEvaluate.every((e) => this.isSettled(body.chatId, e.m))) {
        unchanged = true;
        return;
      }
      await c.apply(ops);
      c.chats.set(chat.chatId, chat);
      c.members.set(chat.chatId, next);
    });
    if (unchanged) {
      c.msgs.noteChatState(body.chatId);
      if (c.keys.distributionOwed(body.chatId)) await c.keys.distribute(body.chatId); // a member without our sender key still gets it (that is how a lost SKD is re-sent)
      if (!this.retried.has(body.chatId)) await this.retryParked(body.chatId);
      if (c.keys.hasHeld()) await c.keys.drainHeld();
      c.msgs.afterChatState(body.chatId);
      return;
    }
    if (created) await c.keys.ensureSender(body.chatId); // a chat first learned from the server (restored device): it needs a sender chain like createChat/join give it
    c.msgs.noteChatState(body.chatId);
    for (const e of toEvaluate) await this.evaluateMember(body.chatId, e.m, undefined, e.links);
    for (const u of departed) await this.onDeparted(body.chatId, u, 'removed');
    c.emitChats(body.chatId);
    await c.keys.distribute(body.chatId);
    await this.retryParked(body.chatId);
    await c.keys.drainHeld();
    c.msgs.afterChatState(body.chatId);
  }

  private async retryParked(chatId: string): Promise<void> {
    await this.c.msgs.retryPending(chatId);
    this.retried.add(chatId); // only after it succeeded: a failure leaves the chat out, so the next hello looks again
  }

  /**
   * True when evaluateMember(chatId, m) would change nothing: we hold a contact for exactly this device AND identity key, no key change is pending,
   * no rotation is owed after an adopted key, the contact is not awaiting a verdict and the user is already trusted in this chat. A different key
   * (even with the same device id), an unknown contact or an untrusted member is never settled, so key-change detection and the continuity
   * check (which only ever runs for a DIFFERENT key, and reads `links` from the frame) take the full path.
   */
  private isSettled(chatId: string, m: MemberRecord): boolean {
    const ct = this.c.contacts.get(m.userId);
    return !!ct && ct.deviceId === m.deviceId && ctEqual(ct.identityPub, m.identityPub) && !ct.pendingChange && !ct.rotateOwed?.length && ct.trust !== 'awaiting' && this.isChatTrusted(chatId, m.userId);
  }

  /** `member` frame. */
  async onMemberFrame(f: { chatId: string; op: 'join' | 'leave' | 'removed' | 'promoted' | 'demoted'; userId: string; deviceBundle?: WireBundle; joinProof?: string; invitedBy?: string }): Promise<void> {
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
    if (f.op === 'promoted' || f.op === 'demoted') {
      const role = f.op === 'promoted' ? ('admin' as const) : ('member' as const);
      await c.locks.run(f.chatId, async () => {
        const m = c.members.get(f.chatId)?.get(f.userId);
        const cur = c.chats.get(f.chatId);
        if (!m || !cur || m.left || m.role === role) return;
        const nm = { ...m, role };
        const ops: StoreOp[] = [put('members', nm)];
        let nc: ChatRecord | undefined;
        if (f.userId === self) {
          nc = { ...cur, role };
          ops.push(put('chats', nc));
        }
        await c.apply(ops);
        c.members.get(f.chatId)!.set(f.userId, nm);
        if (nc) c.chats.set(f.chatId, nc);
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
  async markClosed(chatId: string, requested: 'removed' | 'left'): Promise<void> {
    const c = this.c;
    const state = requested === 'removed' && this.leaving.has(chatId) ? 'left' : requested;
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
    // From the moment the server may have processed the leave, an answer to one of OUR frames (ack / read / sync / probe: `not_member`)
    // can arrive before the REST call returns. It would close the chat first as 'removed'; the user left on purpose, so it must read 'left'.
    this.leaving.add(chatId);
    try {
      await this.rest(() => this.c.api.leaveChat(chatId));
      await this.markClosed(chatId, 'left');
    } finally {
      this.leaving.delete(chatId);
    }
  }

  /** Group admin only: promote (`admin`) or demote (`member`) another active member. The local roles change when the server's `member` frame arrives (the caller gets it too). */
  async setMemberRole(chatId: string, userId: string, role: 'admin' | 'member'): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND');
    if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
    if (chat.kind !== 'group') throw new EngineError('NOT_GROUP');
    if (chat.role !== 'admin') throw new EngineError('NOT_ADMIN');
    const m = c.members.get(chatId)?.get(userId);
    if (!m || m.left || userId === c.session.userId) throw new EngineError('NOT_FOUND', 'no such active member');
    await this.rest(() => c.api.setMemberRole(chatId, userId, role));
    await this.onMemberFrame({ chatId, op: role === 'admin' ? 'promoted' : 'demoted', userId }); // idempotent with the frame the server also pushes to us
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
  async evaluateMember(chatId: string, m: MemberRecord, bundle?: WireBundle, links?: readonly WireLink[]): Promise<void> {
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
      if (!same && (await this.adoptIfProven(m, links))) existing = c.contacts.get(m.userId)!; // a verified continuity chain: same person, same trust level
      else if (!same) {
        if (existing.pendingChange && existing.pendingChange.deviceId === m.deviceId && ctEqual(existing.pendingChange.identityPub, m.identityPub)) return;
        await this.setContact({ ...existing, pendingChange: { identityPub: m.identityPub, deviceId: m.deviceId, detectedAt: c.now() } });
        c.events.emit('keyChange', { userId: m.userId, chatIds: this.chatsWithUser(m.userId) });
        c.emitChats(...this.chatsWithUser(m.userId));
        return;
      }
      if (same && existing.rotateOwed?.length) {
        try {
          await this.finishRotations(m.userId);
        } catch {
          c.events.emit('error', { code: 'INTERNAL', message: 'could not finish the key rotation after a key change', chatId });
        }
        existing = c.contacts.get(m.userId) ?? existing;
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
    // The group photo is not in history a newcomer is served: an admin hands it over (the inviter, or else the admin with the smallest user id, so one copy per newcomer).
    if (chat.kind === 'group' && chat.photo && chat.photoAt !== undefined && chat.role === 'admin' && (how === 'proof' || this.lowestAdmin(chatId) === c.session.userId)) {
      await c.msgs.enqueueInternal(chatId, { v: 1, t: 'meta', op: 'photo', avatar: chat.photo, at: chat.photoAt });
    }
    await c.msgs.sendProfile(chatId);
  }

  private lowestAdmin(chatId: string): string | undefined {
    return this.c.activeMembers(chatId).filter((m) => m.role === 'admin').map((m) => m.userId).sort()[0];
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
    // A mismatch is fine only when the vouched key is the one we pinned before a verified move to the announced key (the inviter vouched at join time).
    if ((target.deviceId !== v.deviceId || fpHex !== v.fp) && !(await this.vouchedViaChain(ct, target, v))) {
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
    if (!this.isChatTrusted(chatId, userId)) await c.keys.forgoStart(chatId, c.members.get(chatId)!.get(userId)!.deviceId); // explicit TOFU: no history
    if (await this.trustInChat(chatId, userId)) await this.onAccepted(chatId, userId, 'tofu');
    c.emitChats(...this.chatsWithUser(userId));
  }

  /**
   * Group photo (PROTOCOL.md 5h) from the AUTHENTICATED sender of a `gphoto` or `meta{op:"photo"}` message. Honoured only when the chat is a group,
   * the sender is an ACTIVE member whose role is `admin` in OUR records (server-announced roles, as for the group name) and `at` is newer than the
   * change we already hold (so a newcomer's re-sent photo never overrides a later change, and an old one never overrides a newer one).
   * avatar '' = removed (kept as a dated tombstone: `photoAt` stays).
   */
  applyGroupPhoto(chatId: string, senderUserId: string, avatar: string, at: number): Promise<void> {
    const c = this.c;
    return c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      const sender = c.members.get(chatId)?.get(senderUserId);
      if (!chat || chat.kind !== 'group' || !sender || sender.left || sender.role !== 'admin' || senderUserId === c.session.userId) return;
      if (at <= (chat.photoAt ?? -1)) return;
      if (avatar !== '' && !isValidAvatar(avatar)) return;
      await this.storePhoto(chat, avatar === '' ? undefined : avatar, at);
    });
  }

  private async storePhoto(chat: ChatRecord, photo: string | undefined, at: number): Promise<void> {
    const c = this.c;
    const nc: ChatRecord = { ...chat, photo, photoKey: photo ? avatarKeyOf(photo) : undefined, photoAt: at };
    await c.apply([put('chats', nc)]);
    c.chats.set(chat.chatId, nc);
    c.emitChats(chat.chatId);
  }

  /** Group admin only: set (`photo` = validated base64 JPEG) or remove (null) the group photo; every member sees it (a `gphoto` message). */
  async setGroupPhoto(chatId: string, photo: string | null): Promise<void> {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND');
    if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
    if (chat.kind !== 'group') throw new EngineError('NOT_GROUP');
    if (chat.role !== 'admin') throw new EngineError('NOT_ADMIN');
    if (photo !== null && !isValidAvatar(photo)) throw new EngineError('BAD_ARGUMENT', 'not a valid photo');
    const at = Math.max(c.now(), (chat.photoAt ?? 0) + 1);
    // The outbox row and my own chat record change in ONE atomic write (chatPatch), so a crash never leaves one without the other.
    await c.msgs.enqueue(chatId, { v: 1, t: 'gphoto', avatar: photo ?? '', at }, { chatPatch: { photo: photo ?? undefined, photoKey: photo ? avatarKeyOf(photo) : undefined, photoAt: at } });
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
   * `bg`: the profile background (profilebg.ts; already validated by decodeBody): undefined = not announced (keep), '' = none, else a known id.
   */
  async applyProfile(userId: string, name: string, avatar?: string, rawTs?: number, app?: string, appBuild?: string, bg?: string): Promise<void> {
    const ct = this.c.contacts.get(userId);
    if (!ct) return;
    // The server time of a message is not trusted without a bound: one profile stamped far in the future would otherwise pin `profileTs` and make
    // every later honest profile of this contact look "older" for good. An implausible stamp is ignored for ordering (the body is still applied).
    const ts = rawTs !== undefined && Number.isFinite(rawTs) && rawTs <= this.c.now() + PROFILE_TS_SKEW_MS ? rawTs : undefined;
    // Newest wins by SERVER time, not by the order of processing (a catch-up page can deliver an older profile after a newer one).
    if (ts !== undefined && ct.profileTs !== undefined && ts < ct.profileTs) return;
    const nextAvatar = avatar === undefined ? ct.avatar : avatar === '' ? undefined : avatar;
    const newTs = ts !== undefined && ts !== ct.profileTs ? ts : undefined;
    // The app version (already validated by decodeBody): a profile without it (older client) leaves what we know untouched.
    const appChanged = app !== undefined && (ct.app !== app || ct.appBuild !== appBuild);
    const nextBg = bg === undefined ? ct.bg : bg === '' ? undefined : bg;
    if (ct.name === name && ct.avatar === nextAvatar && newTs === undefined && !appChanged && ct.bg === nextBg) return;
    const next = { ...ct, name };
    if (nextBg === undefined) delete next.bg;
    else next.bg = nextBg;
    if (appChanged) {
      next.app = app;
      if (appBuild !== undefined) next.appBuild = appBuild;
      else delete next.appBuild;
      next.appAt = ts ?? this.c.now();
    }
    if (newTs !== undefined) next.profileTs = newTs;
    if (nextAvatar === undefined) {
      delete next.avatar;
      delete next.avatarKey;
    } else {
      next.avatar = nextAvatar;
      if (nextAvatar !== ct.avatar || !ct.avatarKey) next.avatarKey = avatarKeyOf(nextAvatar); // hashed once, when the photo changes
    }
    await this.setContact(next);
    this.c.emitChats(...this.chatsWithUser(userId));
    if (ct.avatar !== nextAvatar || ct.bg !== nextBg) this.c.events.emit('profile', { userIds: [userId] });
    // The contact's app version is new to us (an update, or the first time we hear it). Our own announcement may have reached them while they ran a build
    // that ignores the field, and `profSent` would never resend it: answer once with our profile (photo included). It ends there: the other side only answers
    // when OUR version was news to it (see ADR-011). The answer carries the photo too: a peer that upgraded later must end up with our current photo (an old build may have dropped it, and `profSent` only records "queued").
    if (appChanged && this.c.o.appVersion) {
      for (const id of this.chatsWithUser(userId)) if (this.c.chats.get(id)?.kind === 'direct') void this.c.profsync.sendTo(id, { force: true });
    }
  }

  /** Accept the announced key: it becomes the pinned key at level 'unverified'; our sender keys rotate and are redistributed. */
  async acceptKeyChange(userId: string): Promise<void> {
    const ct = this.c.contacts.get(userId);
    if (!ct?.pendingChange) throw new EngineError('BAD_ARGUMENT', 'no pending key change');
    await this.adoptKey(userId, ct.pendingChange.deviceId, ct.pendingChange.identityPub, { keepTrust: false });
  }

  /**
   * Re-pin a contact to a new device/key. `keepTrust: false` is the user's decision (level 'unverified'). `keepTrust: true` is only for a key
   * reached through a VERIFIED continuity chain (`via`): the level stays what it was (never higher), the old key is remembered for 30 days
   * (`prior`: its not yet pulled messages still verify), `linkTs` only grows, and a one-time notice is armed (`moved`). Either way our sender
   * keys rotate in every chat shared with the user and held / pending items are retried.
   */
  async adoptKey(userId: string, deviceId: string, identityPub: Uint8Array, o: { keepTrust: boolean; via?: LinkKind; linkTs?: number }): Promise<void> {
    const c = this.c;
    const ct = c.contacts.get(userId);
    if (!ct) throw new EngineError('NOT_FOUND', 'unknown contact');
    const chatIds = this.chatsWithUser(userId);
    const linkTs = Math.max(ct.linkTs ?? 0, o.linkTs ?? 0);
    const now = c.now();
    const next: ContactRecord = { userId, deviceId, identityPub, trust: o.keepTrust ? ct.trust : 'unverified', name: ct.name, avatar: ct.avatar, avatarKey: ct.avatarKey, ...(ct.bg !== undefined ? { bg: ct.bg } : {}), profileTs: ct.profileTs, firstSeenAt: ct.firstSeenAt, ...(ct.app !== undefined ? { app: ct.app, ...(ct.appBuild !== undefined ? { appBuild: ct.appBuild } : {}), ...(ct.appAt !== undefined ? { appAt: ct.appAt } : {}) } : {}) };
    if (linkTs > 0) next.linkTs = linkTs;
    if (o.keepTrust && o.via) {
      next.prior = { deviceId: ct.deviceId, identityPub: ct.identityPub, until: now + PRIOR_KEY_MS };
      next.moved = { kind: o.via, at: now, ...(ct.trust === 'verified' ? { wasVerified: true as const } : {}) };
    }
    if (chatIds.length) next.rotateOwed = chatIds; // durable with the pin: a crash before the rotations finish is repaired by finishRotations
    await this.setContact(next);
    await this.runOwedRotations(userId);
  }

  /** Rotate our sender key in every chat still owed (one at a time, each removed from the marker once done), then resume sending. */
  private async runOwedRotations(userId: string): Promise<void> {
    const c = this.c;
    if (!c.isActive()) return; // rotateNow is a no-op for a passive tab: keep the marker
    const owed = [...(c.contacts.get(userId)?.rotateOwed ?? [])];
    if (!owed.length) return;
    await c.keys.ensureBundle(userId, true);
    for (const chatId of owed) {
      if (c.chats.get(chatId)?.state === 'active') {
        await c.keys.rotateNow(chatId, 'key-change');
        await c.msgs.retryPending(chatId);
      }
      const cur = c.contacts.get(userId);
      if (cur?.rotateOwed) {
        const rest = cur.rotateOwed.filter((x) => x !== chatId);
        const { rotateOwed: _drop, ...bare } = cur;
        void _drop;
        await this.setContact(rest.length ? { ...bare, rotateOwed: rest } : bare);
      }
    }
    await c.keys.drainHeld();
    c.emitChats(...owed);
    c.msgs.kick();
  }

  /** A contact whose adoption was interrupted (crash, failed fetch) still owes rotations: finish them, serialised with other adoptions. */
  private finishRotations(userId: string): Promise<void> {
    return this.c.locks.run(`adopt:${userId}`, () => this.runOwedRotations(userId));
  }

  /**
   * The announced key differs from the pinned one: adopt it ONLY if the server's `links` form a valid signed chain from the pinned key to it
   * (rules in crypto/continuity.ts). Anything else (no links, too many, any bad link, an older chain) returns false and the caller raises the
   * blocking key-change warning exactly as before. Serialised per user: the several chats shared with a user announce the same change.
   */
  private adoptIfProven(m: MemberRecord, links?: readonly WireLink[]): Promise<boolean> {
    const c = this.c;
    if (!Array.isArray(links) || links.length === 0 || links.length > MAX_LINKS) return Promise.resolve(false);
    return c.locks.run(`adopt:${m.userId}`, async () => {
      const ct = c.contacts.get(m.userId);
      if (!ct) return false;
      if (ct.deviceId === m.deviceId && ctEqual(ct.identityPub, m.identityPub)) return true; // another chat's announcement got here first
      const res = await verifyLinkChain({
        userId: m.userId,
        pinnedDeviceId: ct.deviceId,
        pinnedIdentityPub: ct.identityPub,
        announced: { deviceId: m.deviceId, identityPub: m.identityPub },
        links: chainFrom(links, ct.deviceId),
        lastLinkTs: ct.linkTs,
        now: c.now(),
      });
      if (!res.ok) return false;
      await this.adoptKey(m.userId, m.deviceId, m.identityPub, { keepTrust: true, via: res.kinds.includes('recovery') ? 'recovery' : 'move', linkTs: res.lastTs });
      return true;
    });
  }

  /** The member of `chatId` whose PREVIOUS device (kept for 30 days after a verified move) is `deviceId`, if still within its window. */
  priorSender(chatId: string, deviceId: string, serverTs: number): MemberRecord | undefined {
    const c = this.c;
    for (const m of c.members.get(chatId)?.values() ?? []) {
      const ct = c.contacts.get(m.userId);
      const p = ct?.prior;
      // Only what the old device sent up to the signed move time (+ clock slack): a stolen or stale old device cannot speak under the kept badge afterwards.
      if (p && p.deviceId === deviceId && p.until >= c.now() && !m.left && ct.linkTs !== undefined && serverTs <= ct.linkTs + PRIOR_SKEW_MS) return m;
    }
    return undefined;
  }

  /** The vouched (old) key of `v` is the key we pinned before a verified move to the key the server announces now. */
  private async vouchedViaChain(ct: ContactRecord | undefined, target: MemberRecord, v: { deviceId: string; fp: string }): Promise<boolean> {
    const p = ct?.prior;
    if (!ct || !p || p.until < this.c.now() || ct.deviceId !== target.deviceId || !ctEqual(ct.identityPub, target.identityPub)) return false;
    return p.deviceId === v.deviceId && hex(await fingerprint(p.identityPub)) === v.fp;
  }

  /** The user dismissed the one-time "moved to a new device" notice. */
  async dismissMoved(userId: string): Promise<void> {
    const ct = this.c.contacts.get(userId);
    if (!ct?.moved || ct.moved.noticed) return;
    await this.setContact({ ...ct, moved: { ...ct.moved, noticed: true } });
    this.c.emitChats(...this.chatsWithUser(userId));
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
