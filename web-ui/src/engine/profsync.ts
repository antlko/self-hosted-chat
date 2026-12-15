/**
 * Profile sync (docs/CLIENT-ENGINE.md "Profile sync"). The owner pushes; nothing changes on the wire (a `profile` message body is unchanged).
 *
 * My profile setting carries `rev` (any change) and `avatarRev` (the photo changed); a missing value means 1. Every chat records what was
 * QUEUED into it as `ChatRecord.profSent` (missing = {1,1}, so an upgrade resends nothing). The marker is written in the SAME atomic store
 * write as the outbox row (`enqueue(..., {chatPatch})`): after a crash both exist or neither does. A profile row that fails for good resets
 * the marker to {0,0}.
 *
 *  - LIGHT send: the name only (no `avatar` field; `avatar: ''` announces a removal). Under 1 KB.
 *  - HEAVY send: the name and the photo (up to 24 KB).
 *  - Eager (setProfile): light to every active chat; heavy only to the 10 most recently active non-archived chats and the open chat.
 *  - Lazy heavy, only for a chat that is behind on the photo: the owner sends a message there (profile queued FIRST), opens it, receives a
 *    batch in it, or its direct peer comes online. A chat whose other members already hold the photo through another chat is just marked.
 *  - Trickle: at most one heavy item in flight, the next 10 s after the previous one was sent, paused 5 min after `rate_limited`.
 */
import { isValidAppString, type ProfileBody } from './body';
import type { Ctx } from './ctx';
import type { ChatRecord } from '../store/types';
import { put } from '../store/types';

export interface ProfileSetting {
  name: string;
  avatar?: string;
  rev?: number;
  avatarRev?: number;
  /** The app build whose version was last announced (`tag|build`): a different one bumps `rev` once (ADR-011). */
  appKey?: string;
  /** My profile background (a PROFILE_BG_IDS id; absent = none) and whether contacts may see it. Both stay on this device unless `bgShare`; the wire carries `bg` only while shared. */
  bg?: string;
  bgShare?: boolean;
}
export interface ProfSent {
  rev: number;
  avatarRev: number;
  /** An id was queued into this chat and no retraction since (or a bg row failed for good). Only such a chat is ever sent `bg: ''` (a retraction); cleared when the retraction is queued. Missing = never. */
  bg?: true;
}

export const EAGER_HEAVY = 10;
export const TRICKLE_GAP_MS = 10_000;
export const TRICKLE_PAUSE_MS = 5 * 60_000;
const TRICKLE_START_MS = 3000; // after the hello burst
const SKIP_MS = 10 * 60_000; // a chat that could not be sent to (blocked, closed) is left alone this long

const revOf = (p: ProfileSetting): number => p.rev ?? 1;
const avatarRevOf = (p: ProfileSetting): number => p.avatarRev ?? 1;
export const profSentOf = (ch: ChatRecord): ProfSent => ch.profSent ?? { rev: 1, avatarRev: 1 };

/** Short, non-cryptographic hash (cyrb53) of the photo string: change detection and cache keys only. */
export function avatarKeyOf(avatar: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < avatar.length; i++) {
    const ch = avatar.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export interface SendOpts {
  /** Include the photo when the chat is behind on it (default true). */
  heavy?: boolean;
  /** Send even when the chat is current (a new chat / member). */
  force?: boolean;
  /** Lazy trigger or trickle: skip the chat (marking it) when all its other members already hold the photo through another chat. */
  lazy?: boolean;
}

export class ProfileSync {
  /** undefined = not loaded yet, null = no profile. */
  private cur: ProfileSetting | null | undefined;
  private readonly chain = new Map<string, Promise<unknown>>();
  private trickleId: string | null = null;
  private nextAt = 0;
  private pausedUntil = 0;
  private timer: unknown;
  private readonly skip = new Map<string, number>();
  private gen = 0;

  constructor(private readonly c: Ctx) {}

  // ---- the setting -----------------------------------------------------------------------------

  private async profile(): Promise<ProfileSetting | undefined> {
    if (this.cur === undefined) this.cur = (await this.c.store.getSetting<ProfileSetting>('profile')) ?? null;
    return this.cur ?? undefined;
  }

  /**
   * Read-modify-write of the profile setting (the caller serialises calls). Every call bumps `rev` (a re-save announces the name again, as it always did); `avatarRev` only when the photo changed.
   * `avatar`: undefined = keep, '' = remove, else the new photo (already validated).
   */
  async save(p: { name: string; avatar?: string }): Promise<void> {
    const c = this.c;
    const cur = await c.store.getSetting<ProfileSetting>('profile');
    const avatar = p.avatar === undefined ? cur?.avatar : p.avatar === '' ? undefined : p.avatar;
    const photoChanged = avatar !== cur?.avatar;
    const rev = (cur?.rev ?? 1) + 1;
    const avatarRev = (cur?.avatarRev ?? 1) + (photoChanged ? 1 : 0);
    const value: ProfileSetting = avatar === undefined ? { name: p.name, rev, avatarRev } : { name: p.name, avatar, rev, avatarRev };
    if (cur?.bg !== undefined) value.bg = cur.bg;
    if (cur?.bgShare) value.bgShare = true;
    const key = this.appKey();
    if (key !== undefined) value.appKey = key; // the items sent for this save already announce this build
    await c.apply([{ op: 'put', table: 'settings', value: { key: 'profile', value } }]);
    this.cur = value;
    if (photoChanged) c.events.emit('profile', { userIds: [c.session.userId] });
  }

  /**
   * Choose my profile background and whether contacts see it (`bg` '' = none). What the wire carries is `share && bg`: only a change of THAT bumps
   * `rev` (so every chat that is behind gets one light profile); picking a background while sharing is off sends nothing. Turning sharing off or
   * clearing the background after it was announced sends `bg: ''` (retraction). Returns true when `rev` moved (the caller fans out). Serialised with `save`.
   */
  async saveBackground(bg: string, share: boolean): Promise<boolean> {
    const c = this.c;
    const cur = await c.store.getSetting<ProfileSetting>('profile');
    if (!cur?.name) throw new Error('no profile');
    const before = cur.bgShare && cur.bg ? cur.bg : '';
    const after = share && bg ? bg : '';
    const value: ProfileSetting = { ...cur };
    if (bg) value.bg = bg;
    else delete value.bg;
    if (share) value.bgShare = true;
    else delete value.bgShare;
    const moved = before !== after;
    if (moved) {
      value.rev = (cur.rev ?? 1) + 1;
    }
    await c.apply([{ op: 'put', table: 'settings', value: { key: 'profile', value } }]);
    this.cur = value;
    c.events.emit('profile', { userIds: [c.session.userId] });
    return moved;
  }

  /** The version tag and short build id announced in every profile body (undefined = this engine announces none). */
  private appInfo(): { app: string; b?: string } | undefined {
    const v = this.c.o.appVersion;
    if (!v) return undefined;
    const app = isValidAppString(v.tag) ? v.tag : 'dev';
    const b = v.build.slice(0, 8);
    return isValidAppString(b) ? { app, b } : { app };
  }

  private appKey(): string | undefined {
    const info = this.appInfo();
    return info ? `${info.app}|${info.b ?? ''}` : undefined;
  }

  /**
   * A new build announces its version without a name or photo change: the first call per build bumps `rev` (light item into every chat that is behind,
   * i.e. once per build per chat; `profSent` dedupes). Returns true when `rev` moved (the caller fans out). The caller serialises it with `save`.
   */
  async noteBuild(): Promise<boolean> {
    const key = this.appKey();
    const c = this.c;
    if (key === undefined) return false;
    const cur = await c.store.getSetting<ProfileSetting>('profile');
    if (!cur?.name || cur.appKey === key) return false;
    const value: ProfileSetting = { ...cur, rev: (cur.rev ?? 1) + 1, appKey: key };
    await c.apply([{ op: 'put', table: 'settings', value: { key: 'profile', value } }]);
    this.cur = value;
    return true;
  }

  // ---- eager fan-out (setProfile) --------------------------------------------------------------

  /** Queue the current profile into every active chat that is behind: light everywhere, heavy for the most recently active ones. */
  async fanOut(): Promise<void> {
    const c = this.c;
    const p = await this.profile();
    if (!p?.name) return;
    const active = this.byActivity([...c.chats.values()].filter((ch) => ch.state === 'active'));
    const heavy = new Set<string>();
    if (p.avatar) {
      for (const ch of active) {
        if (heavy.size >= EAGER_HEAVY) break;
        if (!c.archive.isArchived(ch.chatId)) heavy.add(ch.chatId);
      }
      const open = c.msgs.currentChat();
      if (open) heavy.add(open);
    }
    for (const ch of active) await c.msgs.sendProfile(ch.chatId, { heavy: heavy.has(ch.chatId) }); // (sendProfile = sendTo; kept as the one seam tests observe)
    this.kickTrickle();
  }

  private byActivity(list: ChatRecord[]): ChatRecord[] {
    return list.sort((a, b) => b.lastActivityTs - a.lastActivityTs || (a.chatId < b.chatId ? -1 : 1));
  }

  // ---- one chat --------------------------------------------------------------------------------

  /** Queue my profile into one chat if it is behind (or `force`). Serialised per chat: concurrent triggers never queue two. Never throws. Resolves with the clientMsgId queued, or null. */
  sendTo(chatId: string, o: SendOpts = {}): Promise<string | null> {
    const prev = this.chain.get(chatId) ?? Promise.resolve();
    const run = prev.then(() => this.doSend(chatId, o));
    const tail = run.catch(() => null);
    this.chain.set(chatId, tail);
    void tail.then(() => {
      if (this.chain.get(chatId) === tail) this.chain.delete(chatId);
    });
    return run.catch(() => null);
  }

  /** A lazy trigger (message sent / chat opened / batch received / peer online): a heavy send when the chat is behind on the photo. */
  touch(chatId: string): Promise<string | null> {
    return this.sendTo(chatId, { heavy: true, lazy: true });
  }

  /** A direct-chat peer came online. */
  onPeerOnline(userId: string): void {
    const c = this.c;
    if (this.cur === null) return;
    for (const ch of c.chats.values()) {
      if (ch.kind !== 'direct' || ch.state !== 'active' || !this.behind(ch)) continue;
      if (c.activeMembers(ch.chatId).some((m) => m.userId === userId)) void this.touch(ch.chatId);
    }
  }

  /** Is this chat behind on anything? Cheap and synchronous: false until the setting is loaded. */
  private behind(ch: ChatRecord): boolean {
    const p = this.cur;
    if (!p) return false;
    const s = profSentOf(ch);
    return s.rev < revOf(p) || s.avatarRev < avatarRevOf(p);
  }

  private async doSend(chatId: string, o: SendOpts): Promise<string | null> {
    const c = this.c;
    const p = await this.profile();
    const chat = c.chats.get(chatId);
    if (!p?.name || !chat || chat.state !== 'active' || !c.isActive()) return null;
    if (c.chatsvc.blockedBy(chatId).length) return null; // KEY_CHANGE_BLOCKED: the marker stays, a later trigger retries after acceptKeyChange
    const sent = profSentOf(chat);
    const rev = revOf(p);
    const avatarRev = avatarRevOf(p);
    const photoBehind = !!p.avatar && sent.avatarRev < avatarRev;
    const removalBehind = !p.avatar && sent.avatarRev < avatarRev;
    const wantsPhoto = photoBehind && o.heavy !== false; // a light-only pass (eager fan-out of a chat that is not chosen) must not re-queue when only the photo is behind
    if (!o.force && !wantsPhoto && !removalBehind && sent.rev >= rev) return null;
    if (o.lazy && !o.force && wantsPhoto && this.isCovered(chatId, p)) {
      await this.mark(chatId, { rev, avatarRev, ...(sent.bg ? { bg: true as const } : {}) });
      return null;
    }
    const withPhoto = !!p.avatar && o.heavy !== false && (photoBehind || !!o.force);
    const body: ProfileBody = { v: 1, t: 'profile', name: p.name, ...this.appInfo() };
    // `bg` only while shared; a retraction (`bg: ''`) only into a chat that was actually sent an id before (`sent.bg`), so nobody else learns that a background ever existed
    if (p.bgShare && p.bg) body.bg = p.bg;
    else if (sent.bg) body.bg = '';
    if (withPhoto) body.avatar = p.avatar;
    else if (!p.avatar && (removalBehind || avatarRev > 1)) body.avatar = ''; // announce "no photo" (also to a peer that holds an old one)
    const marker: ProfSent = { rev, avatarRev: withPhoto || !p.avatar ? avatarRev : sent.avatarRev, ...(p.bgShare && p.bg ? { bg: true as const } : {}) };
    return c.msgs.enqueueInternal(chatId, body, { chatPatch: { profSent: marker } });
  }

  /** Write only the marker (the members already hold the photo through another chat). */
  private async mark(chatId: string, marker: ProfSent): Promise<void> {
    const c = this.c;
    try {
      await c.locks.run(chatId, async () => {
        const chat = c.chats.get(chatId);
        if (!chat || chat.state !== 'active') return;
        const next = { ...chat, profSent: marker };
        await c.applyActive([put('chats', next)]);
        c.chats.set(chatId, next);
      });
    } catch {
      /* the marker stays behind: a later trigger tries again */
    }
  }

  /** Users who certainly hold my CURRENT profile and photo: other active members of chats whose marker is current and who are trusted there (they hold our sender key). */
  private coveredUsers(p: ProfileSetting): Set<string> {
    const c = this.c;
    const self = c.session.userId;
    const out = new Set<string>();
    for (const ch of c.chats.values()) {
      if (ch.state !== 'active') continue;
      const s = profSentOf(ch);
      if (s.avatarRev < avatarRevOf(p) || s.rev < revOf(p)) continue;
      for (const m of c.activeMembers(ch.chatId)) if (m.userId !== self && c.chatsvc.isChatTrusted(ch.chatId, m.userId)) out.add(m.userId);
    }
    return out;
  }

  private isCovered(chatId: string, p: ProfileSetting, users = this.coveredUsers(p)): boolean {
    const others = this.c.activeMembers(chatId).filter((m) => m.userId !== this.c.session.userId);
    return others.every((m) => users.has(m.userId)); // vacuously true for a chat nobody else is in: a joiner gets the photo from the join-time (forced) send
  }

  // ---- trickle ---------------------------------------------------------------------------------

  /** Make sure the trickle is running (idempotent). */
  kickTrickle(delayMs = TRICKLE_START_MS): void {
    void this.profile().catch(() => undefined); // load the setting so the synchronous presence trigger knows it
    if (this.timer !== undefined) return;
    this.arm(delayMs);
  }

  private arm(ms: number): void {
    this.c.timers.clearTimeout(this.timer);
    this.timer = this.c.timers.setTimeout(() => {
      this.timer = undefined;
      void this.tick().catch(() => undefined);
    }, Math.max(0, ms));
  }

  /** One trickle step: at most one heavy item in flight; covered chats are marked without sending. */
  async tick(): Promise<void> {
    const c = this.c;
    const gen = this.gen;
    if (!c.isActive() || !c.online() || !c.msgs.ready()) return; // resumed by the next hello
    if (this.trickleId) {
      const o = c.outbox.get(this.trickleId);
      if (o && o.state === 'pending') return; // still queued: onSent / onError wake us
      this.trickleId = null;
    }
    const now = c.now();
    const wait = Math.max(this.pausedUntil, this.nextAt) - now;
    if (wait > 0) return this.arm(wait);
    const p = await this.profile();
    if (!p?.name || !p.avatar || gen !== this.gen) return;
    const users = this.coveredUsers(p);
    const behind = this.byActivity([...c.chats.values()].filter((ch) => ch.state === 'active' && profSentOf(ch).avatarRev < avatarRevOf(p)));
    behind.sort((a, b) => Number(c.archive.isArchived(a.chatId)) - Number(c.archive.isArchived(b.chatId))); // stable: archived chats last
    for (const ch of behind) {
      if ((this.skip.get(ch.chatId) ?? 0) > now) continue;
      if (this.isCovered(ch.chatId, p, users)) {
        await this.mark(ch.chatId, { rev: Math.max(profSentOf(ch).rev, revOf(p)), avatarRev: avatarRevOf(p), ...(profSentOf(ch).bg ? { bg: true as const } : {}) });
        continue;
      }
      const id = await this.sendTo(ch.chatId, { heavy: true, lazy: true });
      if (gen !== this.gen) return;
      if (id) {
        this.trickleId = id;
        return;
      }
      this.skip.set(ch.chatId, c.now() + SKIP_MS);
    }
  }

  /** An outbox row was sent (or turned up as ours in a batch). */
  noteSent(clientMsgId: string): void {
    if (clientMsgId !== this.trickleId) return;
    this.trickleId = null;
    this.nextAt = this.c.now() + TRICKLE_GAP_MS;
    this.arm(TRICKLE_GAP_MS);
  }

  /** The server answered `rate_limited` to a profile row: pause the trickle. */
  noteRateLimited(): void {
    this.pausedUntil = this.c.now() + TRICKLE_PAUSE_MS;
    this.arm(TRICKLE_PAUSE_MS);
  }

  /** A profile row failed for good (the chat's marker is reset by the caller). */
  noteFailed(clientMsgId: string, chatId: string): void {
    this.skip.set(chatId, this.c.now() + SKIP_MS);
    if (clientMsgId !== this.trickleId) return;
    this.trickleId = null;
    this.nextAt = this.c.now() + TRICKLE_GAP_MS;
    this.arm(TRICKLE_GAP_MS);
  }

  /** A chat was erased locally. */
  forgetOutbox(clientMsgIds: string[]): void {
    if (this.trickleId && clientMsgIds.includes(this.trickleId)) this.trickleId = null;
  }

  /** Engine stopped: no timer survives, a restart begins with a clean trickle. */
  stop(): void {
    this.gen++;
    this.c.timers.clearTimeout(this.timer);
    this.timer = undefined;
    this.trickleId = null;
    this.nextAt = 0;
    this.pausedUntil = 0;
    this.skip.clear();
  }

  /** lock(): additionally forget the cached setting. */
  reset(): void {
    this.stop();
    this.cur = undefined;
    this.chain.clear();
  }
}
