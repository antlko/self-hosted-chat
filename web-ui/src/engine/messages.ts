/** Messaging: outbox (encrypt once, persist before send), ingest/decrypt batches, acks, read cursors, pagination. */
import { type Bytes, CryptoError, parseEnvelopeHeader, sealMessage } from '../crypto';
import type { ServerFrame, WireMsgItem } from '../api/types';
import { EngineError } from './errors';
import { type ChatRecord, type MessageRecord, type OutboxRecord, type PendingRef, type StoreOp, del, put } from '../store/types';
import type { DecryptGroup } from '../sync/decrypt';
import { outgoingStatus } from '../sync/status';
import { SliceYielder } from '../sync/yield';
import { DELETABLE, EVENT_KINDS, MAX_BODY_BYTES, MAX_DELETE_IDS, type MessageBody, PREVIEWABLE, REACTABLE, REACTIONS_KNOWN, decodeBody, encodeBody, isHiddenRow, isUuid, mediaIdsOf, previewOf } from './body';
import type { Ctx } from './ctx';
import { defaultHighWater } from './highwater';
import type { DeleteOutcome, DeleteResult, HighWaterStore, MessagePage, MessageView, ReactionOutcome, RotationReason } from './types';
import { b64, newUuid, unb64, uuidToBytes } from './util';
import { type SendOpts } from './profsync';
import { mergeByOrdinal } from './outbox-index';

const BATCH = 100;
const WINDOW = 64;
const MAX_PENDING = 2000;
const STALE_INFLIGHT_MS = 15_000;
const SYNC_TTL_MS = 10_000;
const FLUSH_RETRY_MS = 3000; // default for opts.sendRetryMs

type Effect = () => Promise<void> | void;

/**
 * Failure reason of a message whose counter lies below the first counter of the sender chain this device was given (the crypto layer reports it as
 * REPLAY). Our chain starts at the counter current when the sender learned about this device, so everything below was sealed before that: it was never
 * meant for us (the message was sequenced after our join but sealed before the sender saw it). Such a row is stored (the cursor must advance) but hidden.
 * Members that were in the group from the chain start get the chain from counter 0 (KeyService.newSender), so a genuinely lost message is not affected.
 */
const PREDATES = 'PREDATES_JOIN';
const failedBody = (reason: string): MessageBody | null => (reason === PREDATES ? { v: 1, t: 'unknown', h: 1 } : null);

interface Cand {
  seq: number;
  from: string;
  clientMsgId: string;
  envelope: Uint8Array;
  ts: number;
}
type Resolved =
  | { c: Cand; state: 'ok'; body: MessageBody; senderUserId: string }
  | { c: Cand; state: 'pending'; reason: string; senderUserId: string }
  | { c: Cand; state: 'failed'; reason: string; senderUserId: string };

/** A delete that arrived before (or while) its target could be matched: kept until the target shows up, then checked against the target's real sender. */
interface DeleteIntent {
  id: string;
  userId: string;
  device: string;
  ts: number;
}
/** A reaction that arrived before (or while) its target could be matched. One per (id, userId): the highest (at, seq). Applied when the target is ok and its real author equals `from`. */
interface ReactionIntent {
  id: string;
  from: string;
  userId: string;
  device: string;
  e: string;
  at: number;
  seq: number;
  ts: number;
}
type ReactionSlot = NonNullable<MessageRecord['reactions']>[number];
const MAX_SLOTS = 256;
const newer = (at: number, s: number, o: { at: number; s: number }): boolean => at > o.at || (at === o.at && s > o.s);
export const rxIntentKey = (chatId: string): string => `rxintents:${chatId}`;
const INTENT_MAX_AGE_MS = 120 * 24 * 3600 * 1000; // well beyond the default 30-day server retention: the target cannot arrive later than that
const INTENT_PER_DEVICE = 100; // a hostile member cannot evict other members' intents or grow the list
const INTENT_PER_CHAT = 2000;
const IDXRM_CAP = 2000;
export const intentKey = (chatId: string): string => `delintents:${chatId}`;
export const idxRmKey = (chatId: string): string => `idxrm:${chatId}`;
/** The delete's authenticated sender is the target's sender: same device and (when the target's user is known) same user. */
const sameSender = (target: Pick<MessageRecord, 'senderDevice' | 'senderUserId'>, by: { device: string; userId: string }): boolean =>
  !!by.device && !!by.userId && target.senderDevice === by.device && (target.senderUserId === '' || target.senderUserId === by.userId);

/** Shared bounds of the delete and reaction intent lists (oldest first in, oldest first out): age, per sending device, per chat. */
function boundIntents<T extends { device: string; ts: number }>(list: T[], now: number): T[] {
  const per = new Map<string, number>();
  const kept: T[] = [];
  for (let k = list.length - 1; k >= 0; k--) {
    const x = list[k]!;
    const n = per.get(x.device) ?? 0;
    if (now - x.ts > INTENT_MAX_AGE_MS || n >= INTENT_PER_DEVICE) continue;
    per.set(x.device, n + 1);
    kept.push(x);
  }
  kept.reverse();
  if (kept.length > INTENT_PER_CHAT) kept.splice(0, kept.length - INTENT_PER_CHAT);
  return kept;
}

interface DeleteEffects {
  ops: StoreOp[];
  /** Added to the chat's unread (<= 0). */
  unread: number;
  /** Rows changed that were not part of the batch (their seqs must be dropped from the preview source). */
  dropSeqs: Set<number>;
  removed: { seq: number; clientMsgId: string; mediaIds: string[] }[];
}

const tombstone = (r: MessageRecord, mode: 'me' | 'all'): MessageRecord => ({
  chatId: r.chatId, seq: r.seq, clientMsgId: r.clientMsgId, senderDevice: r.senderDevice, senderUserId: r.senderUserId, ts: r.ts, outgoing: r.outgoing, state: 'ok', kind: 'unknown', body: null, deleted: mode,
});

const weight = (r: Pick<MessageRecord, 'state' | 'kind'>): number => (r.state === 'pending-decrypt' ? 1 : r.state === 'ok' && PREVIEWABLE.has(r.kind) ? 1 : 0);

export class MessageService {
  private readonly inflight = new Map<string, number>();
  private readonly retryAt = new Map<string, number>();
  private flushing = false;
  private rekick = false;
  private ordinal = 0;
  private flushTimer: unknown;

  private readonly syncing = new Map<string, number>();
  private readonly ackDirty = new Set<string>();
  private ackTimer: unknown;
  private readonly acked = new Map<string, number>();
  private readonly viewed = new Map<string, number>();
  private readonly readTimers = new Map<string, unknown>();
  private readonly readSent = new Map<string, number>();
  private openChat: string | null = null;
  private readonly stateSeen = new Set<string>();
  private probePending = false;
  private readonly syncAfter = new Map<string, number>();
  private readonly watch = new Map<string, { timer: unknown; tries: number }>();
  private readonly stalled = new Set<string>();
  private readonly overflow = new Set<string>();
  private readonly retrying = new Map<string, { again: boolean; p: Promise<void> }>();
  private readonly hw: HighWaterStore;
  /** False from `welcome` until the hello burst (dms, chat_states, first pages) has been processed: nothing is sent before trust/membership is known. */
  private helloDone = false;

  constructor(private readonly c: Ctx) {
    this.hw = c.o.highWater ?? defaultHighWater();
  }

  init(): void {
    let m = 0;
    for (const o of this.c.outbox.values()) if (o.ordinal > m) m = o.ordinal;
    this.ordinal = m;
  }

  /** Forget all in-memory state (lock()). */
  reset(): void {
    this.stop();
    for (const id of [...this.watch.keys()]) this.disarmWatchdog(id);
    this.inflight.clear();
    this.retryAt.clear();
    this.syncing.clear();
    this.syncAfter.clear();
    this.stalled.clear();
    this.overflow.clear();
    this.ackDirty.clear();
    this.acked.clear();
    this.viewed.clear();
    this.readSent.clear();
    this.stateSeen.clear();
    this.openChat = null;
    this.helloDone = false;
    this.lastCatchUp = 0;
    this.c.profsync.reset();
  }

  /** True once the hello burst has been processed (nothing is sent before that). */
  ready(): boolean {
    return this.helloDone;
  }

  /**
   * Messages the server has beyond our cursors in chats that are actively catching up (connected, not stalled, not backed off).
   * 0 when offline: "catching up" is only claimed while a pull can really make progress.
   */
  catchUpOutstanding(): number {
    const c = this.c;
    if (!c.online()) return 0;
    let n = 0;
    for (const chat of c.chats.values()) {
      if (chat.state !== 'active' || this.stalled.has(chat.chatId) || this.overflow.has(chat.chatId)) continue;
      if (chat.serverLastSeq > chat.cursor) n += chat.serverLastSeq - chat.cursor;
    }
    return n;
  }

  private lastCatchUp = 0;
  /** Emits `catchUp` when the outstanding count changed (cheap: one pass over the chat map). */
  emitCatchUp(): void {
    const n = this.catchUpOutstanding();
    if (n === this.lastCatchUp) return;
    this.lastCatchUp = n;
    this.c.events.emit('catchUp', { outstanding: n });
  }

  /** Connected and every active chat is caught up (no pull in flight, cursor at the server's last seq): the QR move may start. */
  allCaughtUp(): boolean {
    for (const chat of this.c.chats.values()) if (chat.state === 'active' && !this.caughtUp(chat.chatId)) return false;
    return this.c.online() && this.helloDone;
  }

  /** The chat on screen, if any. */
  currentChat(): string | null {
    return this.openChat;
  }

  /** The chat was erased locally: drop every in-memory trace of it (timers, cursors, read/ack state, queued sends). */
  forgetChat(chatId: string, clientMsgIds: string[]): void {
    this.disarmWatchdog(chatId);
    this.c.timers.clearTimeout(this.readTimers.get(chatId));
    for (const m of [this.syncing, this.syncAfter, this.acked, this.viewed, this.readTimers, this.readSent, this.retrying] as Map<string, unknown>[]) m.delete(chatId);
    for (const st of [this.ackDirty, this.stateSeen, this.stalled, this.overflow]) st.delete(chatId);
    for (const id of clientMsgIds) {
      this.inflight.delete(id);
      this.retryAt.delete(id);
    }
    this.c.profsync.forgetOutbox(clientMsgIds);
    if (this.openChat === chatId) this.openChat = null;
  }

  // ---- send -----------------------------------------------------------------------------------

  /** Catch-up of the chat is complete: connected, hello burst processed, cursor at the server's last seq, no pull in flight. */
  private caughtUp(chatId: string): boolean {
    const c = this.c;
    const chat = c.chats.get(chatId);
    if (!chat) return false;
    if (!c.online() || !this.helloDone) return false;
    if (this.stalled.has(chatId)) return false; // a stalled catch-up is NOT caught up: the rollback gate stays closed
    const at = this.syncing.get(chatId);
    if (at !== undefined && c.now() - at < SYNC_TTL_MS) return false;
    return chat.cursor >= chat.serverLastSeq;
  }

  private hasUnsealed(chatId: string): boolean {
    return this.c.outbox.hasUnsealed(chatId);
  }

  /**
   * Rollback window: while connected but not caught up, a locally restored chain could collide with counters the server
   * already saw. We then queue the message UNSEALED (body encrypted at rest) and seal it once catch-up completes.
   * Offline we seal immediately; the separate high-water mark (see highwater.ts) protects that case.
   */
  private shouldDefer(chatId: string): boolean {
    return this.hasUnsealed(chatId) || (this.c.online() && !this.caughtUp(chatId));
  }

  private readonly markMirror = new Map<string, number>();
  private hwWarned = false;
  private hwWarn(code: string, message: string): void {
    if (this.hwWarned) return;
    this.hwWarned = true;
    this.c.events.emit('error', { code, message });
  }
  /** Highest known mark: this process's own writes, or the durable store. A throwing/unavailable store counts as "unknown". */
  private async readMark(key: string): Promise<number | undefined> {
    let durable: number | undefined;
    try {
      durable = await this.hw.get(key);
    } catch {
      this.hwWarn('HIGHWATER_UNAVAILABLE', 'high-water store unreadable; sender chains with issued counters are rotated before sealing');
    }
    const mem = this.markMirror.get(key);
    return durable === undefined ? mem : mem === undefined ? durable : Math.max(durable, mem);
  }
  private async writeMark(key: string, n: number): Promise<void> {
    if (n > (this.markMirror.get(key) ?? -1)) this.markMirror.set(key, n);
    try {
      await this.hw.set(key, n);
    } catch {
      // Sending must keep working; the next engine start finds no verifiable mark and rotates.
      this.hwWarn('HIGHWATER_WRITE_FAILED', 'could not persist the sender counter high-water mark; the sender key will be rotated after a restart');
    }
  }

  /** Seal `ob` with the (possibly rotated) sender chain. Returns the sealed outbox record and the ops to persist atomically. */
  private async sealInto(chatId: string, ob: OutboxRecord): Promise<{ sealed: OutboxRecord; ops: StoreOp[]; rotated: RotationReason | null }> {
    const c = this.c;
    if (!c.isActive()) throw new EngineError('PASSIVE_TAB');
    // read sender state -> (rotate?) -> seal -> persist -> mark: all inside the caller's chat lock (plus the account lock across tabs)
    let st = await c.keys.loadSender(chatId);
    let rotated: RotationReason | null = null;
    if (!st) st = c.keys.newSender(chatId);
    else {
      const mark = await this.readMark(`${chatId}:${st.chain.skId}`);
      if (mark !== undefined && mark > st.chain.n) rotated = 'rollback'; // restored/rolled-back chain state
      else if (mark === undefined && st.chain.n > 0) rotated = 'unverifiable'; // counters were issued but no verifiable mark: fail closed
      else rotated = c.keys.rotationDue(st);
      if (rotated) st = c.keys.newSender(chatId, st);
    }
    if (rotated) c.events.emit('rotation', { chatId, reason: rotated, skId: st.chain.skId });
    const envelope = await sealMessage({
      identityKey: c.session.identity.privateKey,
      context: { chatId: uuidToBytes(chatId), senderDev: c.session.deviceIdBytes, clientMsgId: uuidToBytes(ob.clientMsgId) },
      chain: st.chain,
      plaintext: encodeBody(ob.body),
    });
    st.count++;
    await this.writeMark(`${chatId}:${st.chain.skId}`, st.chain.n);
    const sealed: OutboxRecord = { ...ob, envelope, unsealed: undefined };
    // Chain state + sealed envelope in ONE atomic write, before anything is sent.
    return { sealed, ops: [put('outbox', sealed), await c.keys.senderOp(chatId, st)], rotated };
  }

  /**
   * Queue a message. Normally seals once and persists (outbox row + advanced chain state, one atomic write) before the flush
   * loop may send. Throws KEY_CHANGE_BLOCKED while a member's key change is unaccepted.
   * `opts.chatPatch` is merged into the chat record in the SAME atomic write as the outbox row (the profile-sync marker: both durable or neither).
   * `opts.internal` marks protocol messages (they never trigger the lazy profile push).
   */
  async enqueue(chatId: string, body: MessageBody, opts: { chatPatch?: Partial<ChatRecord>; internal?: boolean } = {}): Promise<string> {
    const c = this.c;
    if (c.session.state === 'unregistered') throw new EngineError('NOT_REGISTERED');
    if (!c.isActive()) throw new EngineError('PASSIVE_TAB');
    if (!c.chats.get(chatId)) throw new EngineError('NOT_FOUND', 'unknown chat');
    if (encodeBody(body).length > MAX_BODY_BYTES) throw new EngineError('MESSAGE_TOO_LARGE');
    // The owner writes in a chat that has not got my photo yet: the profile is queued FIRST (lower ordinal than this message).
    if (!opts.internal && PREVIEWABLE.has(body.t)) await this.c.profsync.touch(chatId);
    let rotated: RotationReason | null = null;
    const id = await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId); // may have been erased (deleteChat) while we waited for the lock
      if (!chat) throw new EngineError('NOT_FOUND', 'unknown chat');
      if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
      const blocked = c.chatsvc.blockedBy(chatId);
      if (blocked.length) throw new EngineError('KEY_CHANGE_BLOCKED', 'a member key changed', { userIds: blocked });
      const clientMsgId = newUuid();
      let ob: OutboxRecord = { clientMsgId, chatId, ordinal: ++this.ordinal, envelope: new Uint8Array(0), body, createdAt: c.now(), state: 'pending', attempts: 0, unsealed: true };
      let ops: StoreOp[] = [put('outbox', ob)];
      if (!this.shouldDefer(chatId)) {
        const r = await this.sealInto(chatId, ob);
        ob = r.sealed;
        ops = r.ops;
        rotated = r.rotated;
      }
      c.outbox.set(clientMsgId, ob); // visible to the preview refresh below; rolled back on failure
      try {
        const next = { ...(await this.refreshPreview(chat)), ...opts.chatPatch };
        await c.applyActive([...ops, put('chats', next)]);
        c.chats.set(chatId, next);
      } catch (e) {
        c.outbox.delete(clientMsgId);
        throw e;
      }
      return clientMsgId;
    });
    c.events.emit('messages', { chatId, change: 'added', seqs: [], clientMsgIds: [id] });
    c.emitChats(chatId);
    if (rotated) await c.keys.distribute(chatId);
    if (this.hasUnsealed(chatId)) this.scheduleSeal(chatId);
    this.kick();
    return id;
  }

  private sealTimers = new Set<string>();
  private scheduleSeal(chatId: string): void {
    if (this.sealTimers.has(chatId)) return;
    this.sealTimers.add(chatId);
    this.c.timers.setTimeout(() => {
      this.sealTimers.delete(chatId);
      void this.trySeal(chatId).catch(() => undefined);
    }, 300);
  }

  /** Seal queued (unsealed) messages of a chat once its catch-up is complete. */
  async trySeal(chatId: string): Promise<void> {
    const c = this.c;
    if (!this.hasUnsealed(chatId)) return;
    if (!this.caughtUp(chatId)) {
      if (c.online()) this.scheduleSeal(chatId);
      return;
    }
    let rotated: RotationReason | null = null;
    await c.locks.run(chatId, async () => {
      if (!this.caughtUp(chatId)) return;
      const items = c.outbox.chatItems(chatId).filter((o) => o.unsealed);
      for (const it of items) {
        const r = await this.sealInto(chatId, it);
        await c.applyActive(r.ops);
        c.outbox.set(it.clientMsgId, r.sealed);
        rotated = r.rotated ?? rotated;
      }
    });
    c.events.emit('messages', { chatId, change: 'updated', seqs: [], clientMsgIds: [] });
    if (rotated) await c.keys.distribute(chatId);
    this.kick();
  }

  /**
   * Protocol messages (member_add, meta, profile): failures are reported (`error` event), never thrown into the caller's flow.
   * Resolves with the clientMsgId, or null when nothing was queued (then a `chatPatch` was NOT written either).
   */
  async enqueueInternal(chatId: string, body: MessageBody, opts: { chatPatch?: Partial<ChatRecord> } = {}): Promise<string | null> {
    try {
      return await this.enqueue(chatId, body, { ...opts, internal: true });
    } catch (e) {
      this.c.events.emit('error', { code: e instanceof EngineError ? e.code : 'INTERNAL', message: `could not queue ${body.t} message`, chatId });
      return null;
    }
  }

  /** Queue my profile into a chat. Default = a new chat or member (heavy, even when current); the eager fan-out passes its own options. */
  async sendProfile(chatId: string, o: SendOpts = { heavy: true, force: true }): Promise<void> {
    await this.c.profsync.sendTo(chatId, o);
  }

  /** Re-queue a failed outbox item (same envelope, same clientMsgId). */
  async retry(clientMsgId: string): Promise<void> {
    const ob = this.c.outbox.get(clientMsgId);
    if (!ob || ob.state !== 'failed') return;
    const n = { ...ob, state: 'pending' as const, failure: undefined };
    await this.c.apply([put('outbox', n)]);
    this.c.outbox.set(clientMsgId, n);
    this.c.events.emit('messages', { chatId: ob.chatId, change: 'updated', seqs: [], clientMsgIds: [clientMsgId] });
    this.kick();
  }

  /** Drop a failed item (its chain counter stays consumed; receivers simply skip it). */
  async discard(clientMsgId: string): Promise<void> {
    const ob = this.c.outbox.get(clientMsgId);
    if (!ob || ob.state !== 'failed') return;
    await this.c.locks.run(ob.chatId, async () => {
      const chat = this.c.chats.get(ob.chatId);
      this.c.outbox.delete(clientMsgId);
      const ops: StoreOp[] = [del('outbox', clientMsgId)];
      if (chat) {
        const next = await this.refreshPreview(chat);
        ops.push(put('chats', next));
        this.c.chats.set(ob.chatId, next);
      }
      await this.c.apply(ops);
    });
    this.c.events.emit('messages', { chatId: ob.chatId, change: 'updated', seqs: [], clientMsgIds: [clientMsgId] });
    this.c.emitChats(ob.chatId);
  }

  kick(): void {
    if (this.flushing) {
      this.rekick = true;
      return;
    }
    this.flushing = true;
    void this.flushLoop()
      .catch((e: unknown) => this.c.events.emit('error', { code: 'INTERNAL', message: `outbox flush failed: ${e instanceof Error ? e.name : 'error'}` }))
      .finally(() => {
        this.flushing = false;
        if (this.rekick) {
          this.rekick = false;
          this.kick();
        }
      });
  }

  private async flushLoop(): Promise<void> {
    const c = this.c;
    if (!c.online() || !this.helloDone) return;
    const now = c.now();
    for (const [id, at] of this.inflight) if (now - at > STALE_INFLIGHT_MS) this.inflight.delete(id);
    // Global ordinal order via the per-chat index (no whole-outbox sort). Per chat, nothing newer is sent past an item that is backed off (retryAt in the future).
    const blocked = new Set<string>();
    const open = new Map<string, boolean>();
    await mergeByOrdinal(c.outbox.sendableByChat(), async (o) => {
      if (this.inflight.size >= WINDOW) return 'stop'; // woken again by onSent
      if (blocked.has(o.chatId)) return false;
      const due = this.retryAt.get(o.clientMsgId) ?? 0;
      if (due > now) {
        // timers can fire a hair early: always re-arm for the remaining time, or the item would wait forever
        this.scheduleFlush(due - now + 2);
        blocked.add(o.chatId);
        return false;
      }
      let ok = open.get(o.chatId);
      if (ok === undefined) {
        ok = c.chats.get(o.chatId)?.state === 'active' && c.chatsvc.blockedBy(o.chatId).length === 0;
        open.set(o.chatId, ok);
      }
      if (!ok) {
        blocked.add(o.chatId);
        return false;
      }
      if (this.inflight.has(o.clientMsgId) || !c.outbox.has(o.clientMsgId)) return true;
      await c.pacer.take();
      if (!c.online() || !this.helloDone) return 'stop';
      if (!c.send({ t: 'send', chatId: o.chatId, clientMsgId: o.clientMsgId, envelope: b64(o.envelope) })) return 'stop';
      this.inflight.set(o.clientMsgId, c.now());
      return true;
    });
  }

  private scheduleFlush(ms: number): void {
    this.c.timers.clearTimeout(this.flushTimer);
    this.flushTimer = this.c.timers.setTimeout(() => this.kick(), ms);
  }

  async onSent(f: Extract<ServerFrame, { t: 'sent' }>): Promise<void> {
    const c = this.c;
    this.inflight.delete(f.clientMsgId);
    this.retryAt.delete(f.clientMsgId);
    c.profsync.noteSent(f.clientMsgId);
    if (!c.outbox.has(f.clientMsgId)) {
      this.kick();
      return;
    }
    let rec: MessageRecord | undefined;
    let rx: { ops: StoreOp[]; changed: string[] } = { ops: [], changed: [] };
    await c.locks.run(f.chatId, async () => {
      const chat = c.chats.get(f.chatId);
      const ob = c.outbox.get(f.clientMsgId);
      if (!chat || !ob) return;
      const exists = await c.store.hasMessage(f.chatId, f.seq);
      rec = { chatId: f.chatId, seq: f.seq, clientMsgId: f.clientMsgId, senderDevice: c.session.deviceId, senderUserId: c.session.userId, ts: f.ts, outgoing: true, state: 'ok', kind: ob.body.t, body: ob.body };
      const ops: StoreOp[] = [del('outbox', f.clientMsgId)];
      if (!exists) {
        ops.push(put('messages', rec));
        rx = await this.applyReactions(chat, [rec], new Set()); // my own reaction echo (the row is deduplicated when the server sends it back)
        ops.push(...rx.ops);
      }
      let next: ChatRecord = { ...chat, serverLastSeq: Math.max(chat.serverLastSeq, f.seq) };
      next.cursor = await this.advance(f.chatId, chat.cursor, new Set([f.seq]));
      next = await this.refreshPreview(next, [rec], [f.clientMsgId]);
      ops.push(put('chats', next));
      await c.apply(ops);
      // the message moves from outbox to store in one step: never absent from both
      c.chats.set(f.chatId, next);
      c.outbox.delete(f.clientMsgId);
    });
    if (!rec) return;
    c.events.emit('messages', { chatId: f.chatId, change: 'updated', seqs: [f.seq], clientMsgIds: [f.clientMsgId] });
    this.emitStored(f.chatId, [rec]);
    this.emitReactions(f.chatId, rx.changed);
    c.emitChats(f.chatId);
    this.scheduleGap(f.chatId);
    void this.trySeal(f.chatId);
    this.kick();
  }

  /** `error` frame attributed to one of our frames via `ref`. */
  async onError(f: Extract<ServerFrame, { t: 'error' }>): Promise<void> {
    const c = this.c;
    const ref = f.ref ?? '';
    const ob = c.outbox.get(ref);
    if (ob) {
      if (f.code === 'not_member') {
        this.inflight.delete(ref);
        await c.chatsvc.markClosed(ob.chatId, 'removed');
      } else if (['rate_limited', 'internal', 'queue_full', 'not_ready'].includes(f.code)) {
        this.inflight.delete(ref);
        if (f.code === 'rate_limited' && ob.body.t === 'profile') c.profsync.noteRateLimited();
        const delay = c.o.sendRetryMs ?? FLUSH_RETRY_MS;
        this.retryAt.set(ref, c.now() + delay);
        this.scheduleFlush(delay);
      } else if (ob.body.t === 'reaction') {
        // refused for good: no UI to retry it, so it is dropped and the view reverts to the stored state
        try {
          await c.locks.run(ob.chatId, async () => {
            if (!c.outbox.has(ref)) return;
            await c.apply([del('outbox', ref)]);
            c.outbox.delete(ref);
          });
        } finally {
          this.inflight.delete(ref);
          this.retryAt.delete(ref);
        }
        this.emitReactions(ob.chatId, [ob.body.id]);
        c.events.emit('error', { code: 'REACTION_FAILED', message: `server refused a reaction (${f.code})`, chatId: ob.chatId });
        this.kick();
      } else {
        // Stay "in flight" until the in-memory state says failed: a flush running during the write below must not send the refused frame again.
        try {
          await c.locks.run(ob.chatId, async () => {
            // re-read under the lock: the row may have been sent, deleted or replaced while we waited for it
            const cur = c.outbox.get(ref);
            if (!cur) return;
            const n = { ...cur, state: 'failed' as const, failure: f.code };
            const ops: StoreOp[] = [put('outbox', n)];
            // A profile row that failed for good: the chat is behind again ({0,0}), the next trigger queues it anew (same write as the failure).
            const chat = ob.body.t === 'profile' ? c.chats.get(ob.chatId) : undefined;
            const reset = chat ? { ...chat, profSent: { rev: 0, avatarRev: 0, ...(ob.body.t === 'profile' && (ob.body.bg !== undefined || chat.profSent?.bg) ? { bg: true as const } : {}) } } : undefined; // keeps `bg`: a failed row may have been the retraction
            if (reset) ops.push(put('chats', reset));
            await c.apply(ops);
            c.outbox.set(ref, n);
            if (reset) c.chats.set(ob.chatId, reset);
          });
        } finally {
          this.inflight.delete(ref);
        }
        if (ob.body.t === 'profile') {
          c.profsync.noteFailed(ref, ob.chatId);
          c.events.emit('error', { code: 'PROFILE_REJECTED', message: `server refused a profile update (${f.code}); it is queued again on the next trigger`, chatId: ob.chatId });
        }
        c.events.emit('messages', { chatId: ob.chatId, change: 'updated', seqs: [], clientMsgIds: [ref] });
        c.emitChats(ob.chatId);
        this.kick();
      }
      return;
    }
    const [kind, a, b] = ref.split(':');
    if (kind === 'skd' && a && b) {
      if (f.code !== 'not_member' && f.code !== 'forbidden') await c.keys.undistribute(a, b);
      return;
    }
    if ((kind === 'sync' || kind === 'ack' || kind === 'read' || kind === 'probe') && a && f.code === 'not_member') {
      await c.chatsvc.markClosed(a, 'removed');
      return;
    }
    if (f.code === 'invalid_cursor' && a) this.acked.delete(a);
    c.events.emit('error', { code: f.code, message: `server rejected a frame (${kind ?? 'unknown'})`, ref });
  }

  // ---- connection life cycle ----------------------------------------------------------------------

  onConnected(): void {
    for (const id of [...this.watch.keys()]) this.disarmWatchdog(id);
    this.inflight.clear();
    this.acked.clear();
    this.syncing.clear();
    this.syncAfter.clear();
    this.stalled.clear();
    this.stateSeen.clear();
    this.readSent.clear();
    this.probePending = true;
    this.helloDone = false;
    this.emitCatchUp();
    this.c.send({ t: 'ping' }); // sentinel: its pong marks the end of the hello burst
  }

  onDisconnected(): void {
    for (const id of [...this.watch.keys()]) this.disarmWatchdog(id);
    this.helloDone = false;
    this.inflight.clear();
    this.syncing.clear();
    this.emitCatchUp();
  }

  noteChatState(chatId: string): void {
    this.stateSeen.add(chatId);
  }

  /** After a chat_state: baseline our delivered/read cursors from the server and (re)send what is ahead. */
  afterChatState(chatId: string): void {
    const c = this.c;
    const chat = c.chats.get(chatId);
    const me = c.members.get(chatId)?.get(c.session.userId);
    if (!chat || !me) return;
    this.acked.set(chatId, Math.max(this.acked.get(chatId) ?? 0, me.deliveredSeq));
    this.readSent.set(chatId, Math.max(this.readSent.get(chatId) ?? 0, me.readSeq));
    if (chat.cursor < chat.serverLastSeq && !this.watch.has(chatId)) this.armWatchdog(chatId, 0); // the hello page must arrive
    this.emitCatchUp();
    if (chat.cursor > (this.acked.get(chatId) ?? 0)) this.scheduleAck(chatId);
    if (chat.readSeq > (this.readSent.get(chatId) ?? 0)) this.sendRead(chatId, chat.readSeq);
    this.kick();
  }

  onPong(): void {
    this.helloDone = true;
    this.c.profsync.kickTrickle();
    if (!this.probePending) return;
    this.probePending = false;
    for (const chat of this.c.chats.values()) {
      if (chat.state === 'active' && !this.stateSeen.has(chat.chatId)) this.c.send({ t: 'sync_more', chatId: chat.chatId, afterSeq: chat.cursor, ref: `probe:${chat.chatId}` });
    }
  }

  // ---- receive ------------------------------------------------------------------------------------

  async onMsgs(f: Extract<ServerFrame, { t: 'msgs' }>): Promise<void> {
    const before = this.c.chats.get(f.chatId)?.cursor ?? 0;
    this.disarmWatchdog(f.chatId); // a reply arrived (processing below is local work)
    await this.ingest(f.chatId, f.items);
    let last = 0;
    for (const i of f.items) if (i.seq > last) last = i.seq;
    const asked = this.syncAfter.get(f.chatId) ?? before;
    if (f.hasMore) {
      if (last > asked) this.requestSync(f.chatId, last);
      else {
        // The server claims more but returned nothing new: stop pulling (a hostile or broken server must not loop us).
        this.syncing.delete(f.chatId);
        this.syncAfter.delete(f.chatId);
        this.stalled.add(f.chatId);
        this.c.events.emit('error', { code: 'SYNC_STALLED', message: 'server did not make progress during catch-up', chatId: f.chatId });
        this.c.emitChats(f.chatId);
      }
    } else {
      this.syncing.delete(f.chatId);
      this.syncAfter.delete(f.chatId);
    }
    this.emitCatchUp();
    await this.trySeal(f.chatId);
  }

  async onMsg(f: Extract<ServerFrame, { t: 'msg' }>): Promise<void> {
    await this.ingest(f.chatId, [{ seq: f.seq, from: f.from, clientMsgId: f.clientMsgId, envelope: f.envelope, ts: f.ts }]);
    this.scheduleGap(f.chatId, 0);
    await this.trySeal(f.chatId);
  }

  private requestSync(chatId: string, afterSeq: number): void {
    this.syncing.set(chatId, this.c.now());
    this.syncAfter.set(chatId, afterSeq);
    this.c.send({ t: 'sync_more', chatId, afterSeq, ref: `sync:${chatId}` });
    this.armWatchdog(chatId, 0);
  }

  /**
   * Catch-up watchdog: every outstanding pull (the hello page or a sync_more) must be answered. No reply within syncWatchdogMs ->
   * ask again once; still nothing -> reconnect (cursors are persisted, hello resumes). Any msgs frame resets it.
   */
  private armWatchdog(chatId: string, tries: number): void {
    this.disarmWatchdog(chatId);
    const ms = this.c.o.syncWatchdogMs ?? 8000;
    const timer = this.c.timers.setTimeout(() => {
      this.watch.delete(chatId);
      const chat = this.c.chats.get(chatId);
      if (!chat || chat.state !== 'active' || !this.c.online() || chat.cursor >= chat.serverLastSeq) return;
      if (tries < 1) {
        this.c.events.emit('error', { code: 'SYNC_RETRY', message: 'catch-up pull got no reply; asking again', chatId });
        this.requestSync(chatId, chat.cursor);
        this.armWatchdog(chatId, tries + 1);
      } else {
        this.c.events.emit('error', { code: 'SYNC_RECONNECT', message: 'catch-up made no progress; reconnecting', chatId });
        this.c.reconnect();
      }
    }, ms);
    this.watch.set(chatId, { timer, tries });
  }

  private disarmWatchdog(chatId: string): void {
    const w = this.watch.get(chatId);
    if (w) this.c.timers.clearTimeout(w.timer);
    this.watch.delete(chatId);
  }

  /** Gap detection: stored cursor behind the highest seq the server told us about -> pull. */
  private scheduleGap(chatId: string, delayMs = 1000): void {
    this.c.timers.setTimeout(() => {
      const chat = this.c.chats.get(chatId);
      if (!chat || chat.state !== 'active' || !this.c.online() || this.stalled.has(chatId)) return;
      const at = this.syncing.get(chatId);
      if (at !== undefined && this.c.now() - at < SYNC_TTL_MS) return;
      if (chat.cursor < chat.serverLastSeq) this.requestSync(chatId, chat.cursor);
    }, delayMs);
  }

  private async advance(chatId: string, start: number, extra: Set<number>): Promise<number> {
    let cur = start;
    for (;;) {
      const n = cur + 1;
      if (extra.has(n) || (await this.c.store.hasMessage(chatId, n))) cur = n;
      else return cur;
    }
  }

  async ingest(chatId: string, items: WireMsgItem[]): Promise<void> {
    const effects: Effect[] = [];
    await this.c.locks.run(chatId, async () => {
      let chat = this.c.chats.get(chatId);
      if (!chat || chat.state !== 'active') return;
      const sorted = items.filter((i) => i.seq > chat!.joinedSeq).sort((a, b) => a.seq - b.seq);
      const cand = sorted.filter((i) => i.seq > chat!.cursor); // the contiguous prefix is stored by definition
      const have = await this.c.store.existingSeqs(chatId, cand.map((i) => i.seq));
      const fresh: WireMsgItem[] = [];
      for (const it of cand) {
        if (have.has(it.seq) || (fresh.length && fresh[fresh.length - 1]!.seq === it.seq)) continue;
        fresh.push(it);
      }
      if (sorted.length) {
        const top = sorted[sorted.length - 1]!.seq;
        if (top > chat.serverLastSeq) {
          chat = { ...chat, serverLastSeq: top };
          this.c.chats.set(chatId, chat);
        }
      }
      // Long catch-up: hand the thread back to the browser between batches (time-budgeted), never reordering anything.
      const slice = fresh.length > BATCH ? new SliceYielder() : null;
      for (let i = 0; i < fresh.length; i += BATCH) {
        chat = await this.processBatch(chat, fresh.slice(i, i + BATCH), effects);
        this.emitCatchUp();
        if (slice && i + BATCH < fresh.length) await slice.maybeYield();
      }
      if (!fresh.length && sorted.length) await this.c.apply([put('chats', this.c.chats.get(chatId)!)]);
    });
    for (const e of effects) {
      try {
        await e();
      } catch (err) {
        this.c.events.emit('error', { code: 'INTERNAL', message: `post-commit step failed: ${err instanceof Error ? err.name : 'error'}`, chatId });
      }
    }
  }

  private async processBatch(chat: ChatRecord, batch: WireMsgItem[], effects: Effect[]): Promise<ChatRecord> {
    const c = this.c;
    const me = c.session.deviceId;
    const recs: MessageRecord[] = [];
    const ops: StoreOp[] = [];
    const cands: Cand[] = [];
    const doneOutbox: string[] = [];
    let rollback = false;
    for (const it of batch) {
      if (it.from === me) {
        const ob = c.outbox.get(it.clientMsgId);
        if (ob) {
          recs.push({ chatId: chat.chatId, seq: it.seq, clientMsgId: it.clientMsgId, senderDevice: me, senderUserId: c.session.userId, ts: it.ts, outgoing: true, state: 'ok', kind: ob.body.t, body: ob.body });
          ops.push(del('outbox', it.clientMsgId));
          doneOutbox.push(it.clientMsgId);
          this.inflight.delete(it.clientMsgId);
          this.c.profsync.noteSent(it.clientMsgId);
        } else {
          // Our own message that we have no record of: local state was lost or rolled back.
          if (await this.isRollback(chat.chatId, it.envelope)) rollback = true;
          recs.push({ chatId: chat.chatId, seq: it.seq, clientMsgId: it.clientMsgId, senderDevice: me, senderUserId: c.session.userId, ts: it.ts, outgoing: true, state: 'failed', kind: 'unknown', body: null, reason: 'OWN_UNKNOWN' });
        }
        continue;
      }
      let env: Bytes;
      try {
        env = unb64(it.envelope);
      } catch {
        recs.push(this.failedRec(chat.chatId, it, 'MALFORMED', ''));
        continue;
      }
      cands.push({ seq: it.seq, from: it.from, clientMsgId: it.clientMsgId, envelope: env, ts: it.ts });
    }
    const { results, chainOps } = await this.resolve(chat, cands);
    ops.push(...chainOps);
    const refs: PendingRef[] = [];
    let pendingCount: number | undefined;
    for (const r of results) {
      if (r.state === 'ok') recs.push({ chatId: chat.chatId, seq: r.c.seq, clientMsgId: r.c.clientMsgId, senderDevice: r.c.from, senderUserId: r.senderUserId, ts: r.c.ts, outgoing: false, state: 'ok', kind: r.body.t, body: r.body });
      else if (r.state === 'pending') {
        pendingCount ??= (await c.store.listPending(chat.chatId)).length;
        if (pendingCount + refs.length >= (c.o.maxPending ?? MAX_PENDING)) {
          // Back-pressure, not loss: do not store it, so the contiguous cursor (and the delivered ack) stops before it.
          // It is pulled again with sync_more once the pending backlog drains.
          if (!this.overflow.has(chat.chatId)) c.events.emit('error', { code: 'PENDING_BACKLOG', message: 'too many messages waiting for a sender key; pausing acks', chatId: chat.chatId });
          this.overflow.add(chat.chatId);
        } else {
          recs.push({ chatId: chat.chatId, seq: r.c.seq, clientMsgId: r.c.clientMsgId, senderDevice: r.c.from, senderUserId: r.senderUserId, ts: r.c.ts, outgoing: false, state: 'pending-decrypt', kind: 'unknown', body: null, reason: r.reason, envelope: r.c.envelope });
          refs.push({ chatId: chat.chatId, seq: r.c.seq, senderDevice: r.c.from });
        }
      } else recs.push(this.failedRec(chat.chatId, { seq: r.c.seq, from: r.c.from, clientMsgId: r.c.clientMsgId, ts: r.c.ts }, r.reason, r.senderUserId));
    }
    recs.sort((a, b) => a.seq - b.seq);
    const dx = await this.applyDeletes(chat, recs); // tombstones recs in place; extra rows (already stored targets) come back as ops
    const rx = await this.applyReactions(chat, recs, dx.dropSeqs);
    let next: ChatRecord = { ...chat };
    next.cursor = await this.advance(chat.chatId, chat.cursor, new Set(recs.map((r) => r.seq)));
    for (const r of recs) if (!r.outgoing && r.seq > chat.readSeq) next.unread += weight(r);
    next.unread = Math.max(0, next.unread + dx.unread);
    next = await this.refreshPreview(next, recs, doneOutbox, dx.removed.length ? { drop: dx.dropSeqs, deep: true } : undefined);
    for (const r of recs) ops.push(put('messages', r));
    ops.push(...dx.ops, ...rx.ops);
    for (const p of refs) ops.push(put('pending', p));
    ops.push(put('chats', next));
    await c.apply(ops); // store-then-ack: nothing is acked before this commit
    c.chats.set(chat.chatId, next);
    for (const id of doneOutbox) c.outbox.delete(id);

    const okRecs = recs.filter((r) => r.state === 'ok' && !r.deleted);
    const incoming = recs.some((r) => !r.outgoing && !r.deleted && r.seq > chat.readSeq && weight(r) > 0); // only NEW, still-visible messages bring an archived chat back
    if (incoming) effects.push(() => c.archive.onIncoming(chat.chatId)); // an archived chat that gets a new message comes back to the list
    if (recs.some((r) => !r.outgoing)) effects.push(async () => void (await c.profsync.touch(chat.chatId))); // lazy profile push: this chat is alive and may be behind on my photo
    effects.push(() => {
      c.events.emit('messages', { chatId: chat.chatId, change: 'added', seqs: recs.map((r) => r.seq), clientMsgIds: recs.map((r) => r.clientMsgId) });
      this.emitDeleted(chat.chatId, 'all', dx.removed);
      this.emitReactions(chat.chatId, rx.changed);
      this.emitStored(chat.chatId, okRecs);
      c.emitChats(chat.chatId);
      this.scheduleAck(chat.chatId);
    });
    if (rollback) effects.push(() => c.keys.rotateNow(chat.chatId, 'rollback'));
    this.bodyEffects(okRecs, effects);
    return next;
  }

  private failedRec(chatId: string, it: { seq: number; from: string; clientMsgId: string; ts: number }, reason: string, senderUserId: string): MessageRecord {
    return { chatId, seq: it.seq, clientMsgId: it.clientMsgId, senderDevice: it.from, senderUserId, ts: it.ts, outgoing: false, state: 'failed', kind: 'unknown', body: failedBody(reason), reason };
  }

  private bodyEffects(recs: MessageRecord[], effects: Effect[]): void {
    for (const r of recs) {
      const b = r.body;
      if (!b || r.outgoing) continue;
      if (b.t === 'member_add') effects.push(() => this.c.chatsvc.handleVouch(r.chatId, r.senderUserId, b));
      else if (b.t === 'meta' && b.op === 'name') effects.push(() => this.c.chatsvc.applyMeta(r.chatId, r.senderUserId, b.name));
      else if (b.t === 'meta' || b.t === 'gphoto') effects.push(() => this.c.chatsvc.applyGroupPhoto(r.chatId, r.senderUserId, b.avatar, b.at));
      else if (b.t === 'profile') effects.push(() => this.c.chatsvc.applyProfile(r.senderUserId, b.name, b.avatar, r.ts, b.app, b.b, b.bg));
    }
  }

  private async isRollback(chatId: string, envelopeB64: string): Promise<boolean> {
    try {
      const { skId, n } = parseEnvelopeHeader(unb64(envelopeB64));
      const st = await this.c.keys.loadSender(chatId);
      return !!st && st.chain.skId === skId && n >= st.chain.n;
    } catch {
      return false;
    }
  }

  /** Decide, per message, whether it can be decrypted now (trusted sender + installed chain) and run the batch backend. */
  private async resolve(chat: ChatRecord, cands: Cand[]): Promise<{ results: Resolved[]; chainOps: StoreOp[] }> {
    const c = this.c;
    const results = new Map<number, Resolved>();
    const groups = new Map<string, { g: DecryptGroup; dev: string; skId: number; installedAt: number; cands: Cand[]; userId: string }>();
    const members = [...(c.members.get(chat.chatId)?.values() ?? [])];
    for (const cand of cands) {
      let mem = members.find((m) => m.deviceId === cand.from);
      const viaPrior = !mem && (mem = c.chatsvc.priorSender(chat.chatId, cand.from, cand.ts)) !== undefined; // the device before a verified move: only what it sent up to the move
      const ct = mem ? c.contacts.get(mem.userId) : undefined;
      const userId = mem?.userId ?? '';
      if (!mem || !ct) {
        results.set(cand.seq, { c: cand, state: 'pending', reason: mem ? 'untrusted' : 'no-sender', senderUserId: userId });
        continue;
      }
      if (ct.trust === 'rejected') {
        results.set(cand.seq, { c: cand, state: 'failed', reason: 'UNTRUSTED', senderUserId: userId });
        continue;
      }
      if (ct.pendingChange || ct.trust === 'awaiting' || (ct.deviceId !== cand.from && !viaPrior) || !c.chatsvc.isChatTrusted(chat.chatId, mem.userId)) {
        results.set(cand.seq, { c: cand, state: 'pending', reason: 'untrusted', senderUserId: userId });
        continue;
      }
      let skId: number;
      try {
        skId = parseEnvelopeHeader(cand.envelope).skId;
      } catch (e) {
        results.set(cand.seq, { c: cand, state: 'failed', reason: e instanceof CryptoError ? e.code : 'MALFORMED', senderUserId: userId });
        continue;
      }
      const gk = `${cand.from}:${skId}`;
      let grp = groups.get(gk);
      if (!grp) {
        const cur = await c.keys.loadRecv(chat.chatId, cand.from, skId);
        if (!cur) {
          results.set(cand.seq, { c: cand, state: 'pending', reason: 'no-key', senderUserId: userId });
          continue;
        }
        grp = { g: { senderDev: uuidToBytes(cand.from), senderIk: viaPrior ? ct.prior!.identityPub : ct.identityPub, chainState: cur.state, items: [] }, dev: cand.from, skId, installedAt: cur.installedAt, cands: [], userId };
        groups.set(gk, grp);
      }
      grp.g.items.push({ seq: cand.seq, clientMsgId: uuidToBytes(cand.clientMsgId), envelope: cand.envelope });
      grp.cands.push(cand);
    }
    const chainOps: StoreOp[] = [];
    if (groups.size) {
      const list = [...groups.values()];
      const out = await c.decrypt.decryptBatch({ chatId: uuidToBytes(chat.chatId), groups: list.map((x) => x.g), nowMs: c.now() });
      for (let i = 0; i < list.length; i++) {
        const grp = list[i]!;
        const gr = out.groups[i]!;
        let anyOk = false;
        for (const o of gr.outcomes) {
          const cand = grp.cands.find((x) => x.seq === o.seq)!;
          if (o.ok) {
            anyOk = true;
            const body = decodeBody(o.plaintext);
            results.set(o.seq, body ? { c: cand, state: 'ok', body, senderUserId: grp.userId } : { c: cand, state: 'failed', reason: 'BAD_BODY', senderUserId: grp.userId });
          } else results.set(o.seq, { c: cand, state: 'failed', reason: o.code === 'REPLAY' ? PREDATES : o.code, senderUserId: grp.userId });
        }
        if (anyOk) chainOps.push(await c.keys.recvOp(chat.chatId, grp.dev, grp.skId, gr.chainState, grp.installedAt));
      }
    }
    return { results: cands.map((x) => results.get(x.seq)!), chainOps };
  }

  /** Messages stored as 'pending-decrypt' are retried when a sender key / trust / member arrives. */
  retryPending(chatId: string): Promise<void> {
    const cur = this.retrying.get(chatId);
    if (cur) {
      // Coalesce: the running pass repeats once more. Do NOT await it: this may be called from that very pass (effects -> vouch -> retry).
      cur.again = true;
      return Promise.resolve();
    }
    const st: { again: boolean; p: Promise<void> } = { again: false, p: Promise.resolve() };
    st.p = (async () => {
      try {
        do {
          st.again = false;
          await this.retryOnce(chatId);
        } while (st.again);
      } finally {
        this.retrying.delete(chatId);
      }
    })();
    this.retrying.set(chatId, st);
    return st.p;
  }

  private async retryOnce(chatId: string): Promise<void> {
    const c = this.c;
    const effects: Effect[] = [];
    await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat || chat.state !== 'active') return;
      const refs = await c.store.listPending(chatId);
      if (!refs.length) return;
      const ops: StoreOp[] = [];
      const cands: Cand[] = [];
      const old = new Map<number, MessageRecord>();
      for (const ref of refs) {
        const rec = await c.store.getMessage(chatId, ref.seq);
        if (!rec || rec.state !== 'pending-decrypt' || !rec.envelope) {
          ops.push(del('pending', chatId, ref.seq));
          continue;
        }
        old.set(rec.seq, rec);
        cands.push({ seq: rec.seq, from: rec.senderDevice, clientMsgId: rec.clientMsgId, envelope: rec.envelope, ts: rec.ts });
      }
      const { results, chainOps } = await this.resolve(chat, cands);
      const resolved: MessageRecord[] = [];
      for (const r of results) {
        if (r.state === 'pending') continue;
        const o = old.get(r.c.seq)!;
        resolved.push(
          r.state === 'ok'
            ? { ...o, senderUserId: r.senderUserId, state: 'ok', kind: r.body.t, body: r.body, reason: undefined, envelope: undefined }
            : { ...o, senderUserId: r.senderUserId, state: 'failed', kind: 'unknown', body: failedBody(r.reason), reason: r.reason, envelope: undefined },
        );
      }
      const dx = await this.applyDeletes(chat, resolved);
      const rx = await this.applyReactions(chat, resolved, dx.dropSeqs);
      let delta = dx.unread;
      for (const rec of resolved) {
        if (rec.seq > chat.readSeq) delta += weight(rec) - 1;
        ops.push(put('messages', rec), del('pending', chatId, rec.seq));
      }
      ops.push(...dx.ops, ...rx.ops);
      if (!resolved.length && !ops.length) return;
      ops.push(...chainOps);
      let next: ChatRecord = { ...chat, unread: Math.max(0, chat.unread + delta) };
      if (resolved.length) next = await this.refreshPreview(next, resolved, [], dx.removed.length ? { drop: dx.dropSeqs, deep: true } : undefined);
      ops.push(put('chats', next));
      await c.apply(ops);
      c.chats.set(chatId, next);
      if (!resolved.length) return;
      const ok = resolved.filter((r) => r.state === 'ok' && !r.deleted);
      effects.push(() => {
        c.events.emit('messages', { chatId, change: 'updated', seqs: [...resolved.map((r) => r.seq), ...dx.removed.map((r) => r.seq)], clientMsgIds: [...resolved.map((r) => r.clientMsgId), ...dx.removed.map((r) => r.clientMsgId)] });
        this.emitDeleted(chatId, 'all', dx.removed);
        this.emitReactions(chatId, rx.changed);
        this.emitStored(chatId, ok);
        c.emitChats(chatId);
      });
      this.bodyEffects(ok, effects);
    });
    for (const e of effects) await e();
    if (this.overflow.delete(chatId)) this.scheduleGap(chatId, 0); // backlog drained: pull what was held back
  }

  private emitStored(chatId: string, messages: MessageRecord[]): void {
    const ok = messages.filter((m) => m.state === 'ok');
    if (!ok.length) return;
    const batch = { chatId, messages: ok.sort((a, b) => a.seq - b.seq) };
    this.c.events.emit('stored', batch);
    try {
      this.c.o.onMessagesStored?.(batch);
    } catch {
      /* hook errors are the hook's problem */
    }
  }

  /** Newest previewable message (outbox first, then stored); also drives list ordering. */
  private async refreshPreview(chat: ChatRecord, extra: MessageRecord[] = [], exclude: string[] = [], del?: { drop: Set<number>; deep?: boolean }): Promise<ChatRecord> {
    const c = this.c;
    let best: ChatRecord['lastPreview'];
    let newest: OutboxRecord | undefined;
    for (const o of c.outbox.chatItems(chat.chatId)) if (!exclude.includes(o.clientMsgId) && PREVIEWABLE.has(o.body.t) && (!newest || o.ordinal > newest.ordinal)) newest = o;
    if (newest) best = { kind: newest.body.t, text: previewOf(newest.body), ts: newest.createdAt, outgoing: true, seq: null };
    else {
      // Incremental (no delete involved): the newest stored previewable message is the kept preview or the newest of the new items, no need to read and decrypt the tail.
      // Exact because every stored row is written through `extra` (or tombstoned through `del`). With no stored baseline the new item must also be at/after serverLastSeq (nothing newer can be stored).
      const lp = chat.lastPreview;
      let cand: MessageRecord | undefined;
      for (const m of extra) if (m.state === 'ok' && !m.deleted && PREVIEWABLE.has(m.kind) && (!cand || m.seq > cand.seq)) cand = m;
      if (!del && (lp && lp.seq !== null ? true : cand && cand.seq >= chat.serverLastSeq)) {
        if (cand && (!lp || lp.seq === null || cand.seq >= lp.seq)) best = { kind: cand.kind, text: previewOf(cand.body), ts: cand.ts, outgoing: cand.outgoing, seq: cand.seq };
        else best = lp;
        return best ? (best === chat.lastPreview && chat.lastActivityTs === Math.max(chat.createdAt, best.ts) ? chat : { ...chat, lastPreview: best, lastActivityTs: Math.max(chat.createdAt, best.ts) }) : chat;
      }
      const recent = (await c.store.queryMessages(chat.chatId, { limit: del?.deep ? 300 : 20, order: 'desc' })).filter((m) => !del?.drop.has(m.seq));
      const all = [...extra, ...recent].filter((m) => m.state === 'ok' && !m.deleted && PREVIEWABLE.has(m.kind)).sort((a, b) => b.seq - a.seq);
      const m = all[0];
      if (m) best = { kind: m.kind, text: previewOf(m.body), ts: m.ts, outgoing: m.outgoing, seq: m.seq };
    }
    if (!best) return del && chat.lastPreview ? { ...chat, lastPreview: undefined } : chat; // after a delete a stale preview must not survive
    return { ...chat, lastPreview: best, lastActivityTs: Math.max(chat.createdAt, best.ts) };
  }

  // ---- deletes ------------------------------------------------------------------------------------------

  private async idxLogOp(chatId: string, seqs: number[]): Promise<StoreOp> {
    const cur = (await this.c.store.getMeta<number[]>(idxRmKey(chatId))) ?? [];
    const next = [...new Set([...cur, ...seqs])].slice(-IDXRM_CAP);
    return put('meta', { key: idxRmKey(chatId), value: next });
  }

  /** Rows whose search-index entries still have to be removed (the removal is durable: the index may not be running when a delete arrives). */
  async listIndexRemovals(): Promise<{ chatId: string; seqs: number[] }[]> {
    const out: { chatId: string; seqs: number[] }[] = [];
    for (const chatId of this.c.chats.keys()) {
      const v = await this.c.store.getMeta<number[]>(idxRmKey(chatId));
      if (Array.isArray(v) && v.length) out.push({ chatId, seqs: [...v] });
    }
    return out;
  }

  async ackIndexRemovals(chatId: string, seqs: number[]): Promise<void> {
    await this.c.locks.run(chatId, async () => {
      const v = await this.c.store.getMeta<number[]>(idxRmKey(chatId));
      if (!Array.isArray(v)) return;
      const gone = new Set(seqs);
      const left = v.filter((s) => !gone.has(s));
      if (left.length === v.length) return;
      await this.c.apply([left.length ? put('meta', { key: idxRmKey(chatId), value: left }) : del('meta', idxRmKey(chatId))]);
    });
  }

  private emitDeleted(chatId: string, mode: 'me' | 'all', removed: DeleteEffects['removed']): void {
    if (!removed.length) return;
    this.c.events.emit('deleted', { chatId, mode, seqs: removed.map((r) => r.seq), clientMsgIds: removed.map((r) => r.clientMsgId), mediaIds: [...new Set(removed.flatMap((r) => r.mediaIds))] });
  }

  /**
   * Received (or late-decrypted) rows `recs`, ascending: executes the delete messages among them and applies stored delete intents to
   * the targets among them. Authorization: the delete's authenticated sender (device AND user) must be the target's sender, in the
   * same chat (lookups are per chat). Tombstones batch members IN PLACE; targets already stored come back as ops. Nothing else is touched.
   */
  private async applyDeletes(chat: ChatRecord, recs: MessageRecord[]): Promise<DeleteEffects> {
    const c = this.c;
    const fx: DeleteEffects = { ops: [], unread: 0, dropSeqs: new Set(), removed: [] };
    const dels = recs.filter((r) => r.state === 'ok' && !r.outgoing && r.body?.t === 'delete');
    const targets = recs.some((r) => r.state === 'ok' && !r.outgoing && !r.deleted && DELETABLE.has(r.kind));
    if (!dels.length && !targets) return fx;
    let intents = (await c.store.getMeta<DeleteIntent[]>(intentKey(chat.chatId))) ?? [];
    let dirty = false;
    const index = new Map(recs.map((r, i) => [r.clientMsgId, i] as const));
    for (const d of dels) {
      const by = { device: d.senderDevice, userId: d.senderUserId };
      for (const id of (d.body as { ids: string[] }).ids) {
        const i = index.get(id);
        const t = i !== undefined ? recs[i]! : await c.store.findMessageByClientId(chat.chatId, id);
        if (t && t.seq === d.seq) continue;
        if (!t || t.state === 'pending-decrypt') {
          // target unknown yet (or not decrypted, so its real sender is not verified yet): remember, check when it shows up
          if (!intents.some((x) => x.id === id && x.device === by.device)) intents = [...intents, { id, userId: by.userId, device: by.device, ts: d.ts }];
          dirty = true;
          continue;
        }
        if (t.state !== 'ok' || t.deleted || !DELETABLE.has(t.kind) || !sameSender(t, by)) continue;
        fx.removed.push({ seq: t.seq, clientMsgId: t.clientMsgId, mediaIds: mediaIdsOf(t.body) });
        if (i !== undefined) recs[i] = tombstone(t, 'all');
        else {
          fx.ops.push(put('messages', tombstone(t, 'all')));
          fx.dropSeqs.add(t.seq);
          if (!t.outgoing && t.seq > chat.readSeq) fx.unread -= weight(t);
        }
      }
    }
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i]!;
      if (r.state !== 'ok' || r.outgoing || r.deleted || !DELETABLE.has(r.kind)) continue;
      const hit = intents.filter((x) => x.id === r.clientMsgId);
      if (!hit.length) continue;
      intents = intents.filter((x) => x.id !== r.clientMsgId); // the target is known now: every intent for it is spent, valid or forged
      dirty = true;
      if (hit.some((x) => sameSender(r, { device: x.device, userId: x.userId }))) {
        fx.removed.push({ seq: r.seq, clientMsgId: r.clientMsgId, mediaIds: mediaIdsOf(r.body) });
        recs[i] = tombstone(r, 'all');
      }
    }
    if (dirty) {
      const kept = boundIntents(intents, c.now());
      fx.ops.push(kept.length ? put('meta', { key: intentKey(chat.chatId), value: kept }) : del('meta', intentKey(chat.chatId)));
    }
    if (fx.dropSeqs.size) fx.ops.push(await this.idxLogOp(chat.chatId, [...fx.dropSeqs]));
    return fx;
  }

  /** Slot update with last-writer-wins on (at, seq); null = nothing changes. A removal is kept as a slot with e '' so an older late reaction cannot bring it back. */
  private withSlot(t: MessageRecord, u: string, e: string, at: number, s: number): MessageRecord | null {
    const cur = t.reactions ?? [];
    const i = cur.findIndex((x) => x.u === u);
    let next: ReactionSlot[];
    if (i >= 0) {
      if (!newer(at, s, cur[i]!)) return null;
      next = cur.slice();
      next[i] = { u, e, at, s };
    } else {
      next = cur.slice();
      if (next.length >= MAX_SLOTS) {
        // full: make room by evicting the oldest cleared slot; otherwise the new user is ignored
        let v = -1;
        for (let k = 0; k < next.length; k++) if (next[k]!.e === '' && (v < 0 || next[k]!.at < next[v]!.at)) v = k;
        if (v < 0) return null;
        next.splice(v, 1);
      }
      next.push({ u, e, at, s });
    }
    return { ...t, reactions: next };
  }

  /**
   * Received (or late-decrypted) rows `recs`: applies the reaction messages among them to their targets and stored reaction intents to the
   * targets among them. Same authorization as deletes: same chat (lookups are per chat), target ok, not deleted, reactable, and the target's real author == body.from.
   * Batch members are replaced IN PLACE; stored targets come back as ops. `skip`: stored seqs tombstoned by applyDeletes in this same step (their put is already in the ops).
   */
  private async applyReactions(chat: ChatRecord, recs: MessageRecord[], skip: Set<number>): Promise<{ ops: StoreOp[]; changed: string[] }> {
    const c = this.c;
    const out: { ops: StoreOp[]; changed: string[] } = { ops: [], changed: [] };
    const rxs = recs.filter((r) => r.state === 'ok' && r.body?.t === 'reaction').sort((a, b) => a.seq - b.seq);
    const targets = recs.some((r) => r.state === 'ok' && !r.deleted && REACTABLE.has(r.kind));
    if (!rxs.length && !targets) return out;
    let intents = (await c.store.getMeta<ReactionIntent[]>(rxIntentKey(chat.chatId))) ?? [];
    let dirty = false;
    const index = new Map(recs.map((r, i) => [r.clientMsgId, i] as const));
    const stored = new Map<string, MessageRecord>(); // stored targets changed in this step (later reactions build on the earlier result)
    const changed = new Set<string>();
    for (const r of rxs) {
      const b = r.body as { id: string; from: string; e: string; at: number };
      const i = index.get(b.id);
      const t: MessageRecord | undefined = i !== undefined ? recs[i] : (stored.get(b.id) ?? (await c.store.findMessageByClientId(chat.chatId, b.id)));
      if (t && i === undefined && skip.has(t.seq)) continue;
      if (t && t.seq === r.seq) continue;
      if (!t || t.state === 'pending-decrypt') {
        // target unknown yet (or its real author is not verified yet): remember the newest per (id, user), check when it shows up
        const k = intents.findIndex((x) => x.id === b.id && x.userId === r.senderUserId);
        const it: ReactionIntent = { id: b.id, from: b.from, userId: r.senderUserId, device: r.senderDevice, e: b.e, at: b.at, seq: r.seq, ts: r.ts };
        if (k < 0) intents = [...intents, it];
        else if (newer(b.at, r.seq, { at: intents[k]!.at, s: intents[k]!.seq })) intents = [...intents.slice(0, k), ...intents.slice(k + 1), it];
        dirty = true;
        continue;
      }
      if (t.state !== 'ok' || t.deleted || !REACTABLE.has(t.kind) || t.senderUserId !== b.from) continue;
      const n = this.withSlot(t, r.senderUserId, b.e, b.at, r.seq);
      if (!n) continue;
      changed.add(n.clientMsgId);
      if (i !== undefined) recs[i] = n;
      else stored.set(n.clientMsgId, n);
    }
    for (let i = 0; i < recs.length; i++) {
      let t = recs[i]!;
      if (t.state !== 'ok' || !REACTABLE.has(t.kind) || !intents.some((x) => x.id === t.clientMsgId)) continue;
      const hit = intents.filter((x) => x.id === t.clientMsgId);
      intents = intents.filter((x) => x.id !== t.clientMsgId); // the target is known now: every intent for it is spent, valid or forged
      dirty = true;
      if (t.deleted) continue;
      hit.sort((a, b) => a.at - b.at || a.seq - b.seq);
      for (const x of hit) {
        if (x.from !== t.senderUserId) continue;
        const n = this.withSlot(t, x.userId, x.e, x.at, x.seq);
        if (n) {
          t = n;
          changed.add(t.clientMsgId);
        }
      }
      recs[i] = t;
    }
    for (const t of stored.values()) out.ops.push(put('messages', t));
    if (dirty) {
      const kept = boundIntents(intents, c.now());
      out.ops.push(kept.length ? put('meta', { key: rxIntentKey(chat.chatId), value: kept }) : del('meta', rxIntentKey(chat.chatId)));
    }
    out.changed = [...changed];
    return out;
  }

  private emitReactions(chatId: string, ids: string[]): void {
    if (ids.length) this.c.events.emit('reactions', { chatId, clientMsgIds: ids });
  }

  private async classify(chatId: string, ids: string[], mode: 'me' | 'all'): Promise<{ results: Map<string, DeleteOutcome>; good: MessageRecord[] }> {
    const c = this.c;
    const results = new Map<string, DeleteOutcome>();
    const good: MessageRecord[] = [];
    for (const id of ids) {
      if (results.has(id)) continue;
      if (mode === 'all' && c.outbox.has(id)) {
        results.set(id, 'not-sent');
        continue;
      }
      const r = await c.store.findMessageByClientId(chatId, id);
      if (!r || r.deleted || isHiddenRow(r)) results.set(id, 'not-found');
      else if (r.state !== 'ok' || !DELETABLE.has(r.kind)) results.set(id, 'not-deletable');
      else if (mode === 'all' && !(r.outgoing && r.senderDevice === c.session.deviceId)) results.set(id, 'not-own');
      else good.push(r);
    }
    return { results, good };
  }

  /** Turns the (re-validated) rows into tombstones: one atomic write with the unread/preview fix-up. */
  private async eraseLocal(chatId: string, ids: string[], mode: 'me' | 'all'): Promise<Map<string, DeleteOutcome>> {
    const c = this.c;
    const removed: DeleteEffects['removed'] = [];
    let out = new Map<string, DeleteOutcome>();
    await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat) throw new EngineError('NOT_FOUND', 'unknown chat');
      const { results, good } = await this.classify(chatId, ids, mode);
      out = results;
      if (!good.length) return;
      const ops: StoreOp[] = [];
      const drop = new Set<number>();
      let unread = 0;
      for (const r of good) {
        ops.push(put('messages', tombstone(r, mode)));
        drop.add(r.seq);
        removed.push({ seq: r.seq, clientMsgId: r.clientMsgId, mediaIds: mediaIdsOf(r.body) });
        if (!r.outgoing && r.seq > chat.readSeq) unread -= weight(r);
        results.set(r.clientMsgId, 'deleted');
      }
      ops.push(await this.idxLogOp(chatId, [...drop]));
      const next = await this.refreshPreview({ ...chat, unread: Math.max(0, chat.unread + unread) }, [], [], { drop, deep: true });
      ops.push(put('chats', next));
      await c.apply(ops);
      c.chats.set(chatId, next);
    });
    if (removed.length) {
      c.events.emit('messages', { chatId, change: 'updated', seqs: removed.map((r) => r.seq), clientMsgIds: removed.map((r) => r.clientMsgId) });
      this.emitDeleted(chatId, mode, removed);
      c.emitChats(chatId);
    }
    return out;
  }

  private checkDeleteArgs(chatId: string, ids: string[]): void {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND', 'unknown chat');
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || !ids.every((x) => typeof x === 'string')) throw new EngineError('BAD_ARGUMENT', 'bad message ids');
  }

  /** "Delete for me": local only, nothing is sent. Allowed in closed chats too. */
  async deleteForMe(chatId: string, ids: string[]): Promise<DeleteResult[]> {
    this.checkDeleteArgs(chatId, ids);
    const out = await this.eraseLocal(chatId, ids, 'me');
    return [...new Set(ids)].map((clientMsgId) => ({ clientMsgId, outcome: out.get(clientMsgId) ?? 'not-found' }));
  }

  /** "Delete for everyone": own, already sequenced messages only. The delete is queued (outbox, resent byte-for-byte) before the local tombstones are written. */
  async deleteForEveryone(chatId: string, ids: string[]): Promise<DeleteResult[]> {
    this.checkDeleteArgs(chatId, ids);
    if (!this.c.isActive()) throw new EngineError('PASSIVE_TAB');
    const { results, good } = await this.classify(chatId, ids, 'all');
    if (good.length) {
      const send = good.map((r) => r.clientMsgId);
      for (let i = 0; i < send.length; i += MAX_DELETE_IDS) await this.enqueue(chatId, { v: 1, t: 'delete', ids: send.slice(i, i + MAX_DELETE_IDS) });
      for (const [id, o] of await this.eraseLocal(chatId, send, 'all')) results.set(id, o);
    }
    return [...new Set(ids)].map((clientMsgId) => ({ clientMsgId, outcome: results.get(clientMsgId) ?? 'not-found' }));
  }

  private rxQueue: Promise<unknown> = Promise.resolve();

  /** Set (emoji) or clear (null) my reaction on a message. Calls are serialised so `at` is strictly increasing per target. */
  setReaction(chatId: string, clientMsgId: string, emoji: string | null): Promise<ReactionOutcome> {
    const p = this.rxQueue.then(() => this.setReactionNow(chatId, clientMsgId, emoji));
    this.rxQueue = p.catch(() => undefined);
    return p;
  }

  private async setReactionNow(chatId: string, clientMsgId: string, emoji: string | null): Promise<ReactionOutcome> {
    const c = this.c;
    if (!isUuid(clientMsgId) || (emoji !== null && !(typeof emoji === 'string' && REACTIONS_KNOWN.has(emoji)))) throw new EngineError('BAD_ARGUMENT', 'bad reaction arguments');
    const chat = c.chats.get(chatId);
    if (!chat) throw new EngineError('NOT_FOUND', 'unknown chat');
    if (c.session.state === 'unregistered') throw new EngineError('NOT_REGISTERED');
    if (!c.isActive()) throw new EngineError('PASSIVE_TAB');
    if (chat.state !== 'active') throw new EngineError('CHAT_CLOSED');
    if (c.outbox.get(clientMsgId)?.chatId === chatId) return 'not-sent';
    const t = await c.store.findMessageByClientId(chatId, clientMsgId);
    if (!t || isHiddenRow(t)) return 'not-found';
    if (t.state !== 'ok' || t.deleted || !REACTABLE.has(t.kind)) return 'not-reactable';
    const me = c.session.userId;
    const queued = this.pendingReactions(chatId).get(clientMsgId);
    const own = t.reactions?.find((x) => x.u === me);
    const want = emoji ?? '';
    if ((queued ? queued.e : (own?.e ?? '')) === want) return 'unchanged';
    const at = Math.max(c.now(), (own?.at ?? -1) + 1, (queued?.at ?? -1) + 1);
    await this.enqueue(chatId, { v: 1, t: 'reaction', id: clientMsgId, from: t.senderUserId, e: want, at });
    this.emitReactions(chatId, [clientMsgId]);
    return 'queued';
  }

  /** Newest-first rows that the UI may show (no delete-for-me rows, no delete control messages), `n + 1` at most when more exist. */
  private async visibleDesc(chatId: string, beforeSeq: number | undefined, n: number): Promise<{ rows: MessageRecord[]; hasMore: boolean }> {
    const out: MessageRecord[] = [];
    let before = beforeSeq;
    for (;;) {
      const rows = await this.c.store.queryMessages(chatId, { beforeSeq: before, limit: n + 1, order: 'desc' });
      for (const r of rows) {
        if (r.deleted === 'me' || isHiddenRow(r)) continue;
        out.push(r);
        if (out.length > n) return { rows: out, hasMore: true };
      }
      if (rows.length <= n) return { rows: out, hasMore: false };
      before = rows[rows.length - 1]!.seq;
    }
  }

  // ---- receipts, acks, reads ------------------------------------------------------------------------

  async onReceipt(f: Extract<ServerFrame, { t: 'receipt' }>): Promise<void> {
    const c = this.c;
    await c.locks.run(f.chatId, async () => {
      const m = c.members.get(f.chatId)?.get(f.userId);
      const chat = c.chats.get(f.chatId);
      if (!m || !chat) return;
      const sane = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
      if (!sane(f.deliveredSeq) || !sane(f.readSeq)) return;
      const dSeq = Math.min(f.deliveredSeq, chat.serverLastSeq); // a receipt cannot cover seqs beyond what exists
      const rSeq = Math.min(f.readSeq, chat.serverLastSeq);
      const nm = { ...m, deliveredSeq: Math.max(m.deliveredSeq, dSeq), readSeq: Math.max(m.readSeq, rSeq) };
      const ops: StoreOp[] = [put('members', nm)];
      let nc = chat;
      if (f.userId === c.session.userId && rSeq > chat.readSeq) {
        // read on another session of mine: clear unread locally
        nc = await this.withReadAdvanced(chat, Math.min(rSeq, chat.cursor));
        ops.push(put('chats', nc));
      }
      await c.apply(ops);
      c.members.get(f.chatId)!.set(f.userId, nm);
      c.chats.set(f.chatId, nc);
    });
    c.events.emit('messages', { chatId: f.chatId, change: 'status', seqs: [], clientMsgIds: [] });
    c.emitChats(f.chatId);
  }

  scheduleAck(chatId: string): void {
    this.ackDirty.add(chatId);
    if (this.ackTimer) return;
    this.ackTimer = this.c.timers.setTimeout(() => {
      this.ackTimer = undefined;
      this.flushAcks();
    }, this.c.o.ackDebounceMs ?? 100);
  }

  /** Ack the max contiguous stored seq per chat (coalesced). Only called after the commit of the messages it covers. */
  flushAcks(): void {
    const c = this.c;
    for (const chatId of [...this.ackDirty]) {
      const chat = c.chats.get(chatId);
      if (!chat || chat.state !== 'active') {
        this.ackDirty.delete(chatId);
        continue;
      }
      const base = this.acked.get(chatId) ?? 0;
      if (chat.cursor > base) {
        if (!c.send({ t: 'ack', chatId, deliveredSeq: chat.cursor, ref: `ack:${chatId}` })) continue; // keep dirty until online
        this.acked.set(chatId, chat.cursor);
      }
      this.ackDirty.delete(chatId);
    }
    c.keys.flushDmAcks();
  }

  isStalled(chatId: string): boolean {
    return this.stalled.has(chatId);
  }

  /** UI: which chat is on screen (read receipts are only sent for it). */
  setOpenChat(chatId: string | null): void {
    this.openChat = chatId;
    if (chatId) void this.c.profsync.touch(chatId); // lazy profile push: opening a chat that is behind on my photo
    if (chatId && this.viewed.has(chatId)) this.armRead(chatId);
  }

  onVisibility(): void {
    if (this.openChat && this.viewed.has(this.openChat)) this.armRead(this.openChat);
  }

  /**
   * UI signal "message `seq` is visible in the viewport". The engine additionally requires the app to be visible and
   * the chat to be the open chat; the read cursor is sent 300 ms after the last report (trailing debounce).
   */
  reportViewed(chatId: string, seq: number): void {
    const prev = this.viewed.get(chatId) ?? 0;
    if (seq > prev) this.viewed.set(chatId, seq);
    this.armRead(chatId);
  }

  private armRead(chatId: string): void {
    this.c.timers.clearTimeout(this.readTimers.get(chatId));
    this.readTimers.set(
      chatId,
      this.c.timers.setTimeout(() => {
        this.readTimers.delete(chatId);
        void this.commitRead(chatId);
      }, this.c.o.readDebounceMs ?? 300),
    );
  }

  private async commitRead(chatId: string): Promise<void> {
    const c = this.c;
    if (this.openChat !== chatId || !(c.o.env?.isVisible() ?? true)) return;
    const seq = this.viewed.get(chatId) ?? 0;
    await c.locks.run(chatId, async () => {
      const chat = c.chats.get(chatId);
      if (!chat || chat.state !== 'active') return;
      const upto = Math.min(seq, chat.cursor);
      if (upto > chat.readSeq) {
        const next = await this.withReadAdvanced(chat, upto);
        await c.apply([put('chats', next)]);
        c.chats.set(chatId, next);
        c.emitChats(chatId);
      }
    });
    const chat = c.chats.get(chatId);
    if (chat && chat.readSeq > (this.readSent.get(chatId) ?? 0)) this.sendRead(chatId, chat.readSeq);
  }

  private sendRead(chatId: string, readSeq: number): void {
    if (this.c.send({ t: 'read', chatId, readSeq, ref: `read:${chatId}` })) this.readSent.set(chatId, readSeq);
  }

  /** Raise the own read cursor and subtract the newly read messages from `unread` (bounded by what was newly read). */
  private async withReadAdvanced(chat: ChatRecord, upto: number): Promise<ChatRecord> {
    let dec = 0;
    let from = chat.readSeq;
    for (;;) {
      const page = await this.c.store.queryMessages(chat.chatId, { afterSeq: from, beforeSeq: upto + 1, limit: 500, order: 'asc' });
      for (const m of page) if (!m.outgoing) dec += weight(m);
      if (page.length < 500) break;
      from = page[page.length - 1]!.seq;
    }
    return { ...chat, readSeq: upto, unread: Math.max(0, chat.unread - dec) };
  }

  // ---- views ------------------------------------------------------------------------------------------

  /** My newest queued reaction per target (highest ordinal wins): the display overlay while the send is in flight. */
  private pendingReactions(chatId: string): Map<string, { e: string; at: number; ordinal: number }> {
    const m = new Map<string, { e: string; at: number; ordinal: number }>();
    for (const o of this.c.outbox.chatItems(chatId)) {
      if (o.body.t !== 'reaction') continue;
      const cur = m.get(o.body.id);
      if (!cur || o.ordinal > cur.ordinal) m.set(o.body.id, { e: o.body.e, at: o.body.at, ordinal: o.ordinal });
    }
    return m;
  }

  private reactionFields(rec: MessageRecord, ov: Map<string, { e: string; at: number; ordinal: number }>): Pick<MessageView, 'reactions' | 'myReaction'> {
    const me = this.c.session.userId;
    let slots = rec.reactions ?? [];
    // a queued reaction is shown only while it is newer than my stored slot (an older one that is still being retried must not cover a newer confirmed one)
    const queued = ov.get(rec.clientMsgId);
    const stored = slots.find((x) => x.u === me);
    const mine = queued && (!stored || queued.at > stored.at) ? queued : undefined;
    if (!slots.length && !mine) return {};
    if (mine) slots = [...slots.filter((x) => x.u !== me), { u: me, e: mine.e, at: mine.at, s: Number.MAX_SAFE_INTEGER }];
    const groups = new Map<string, { emoji: string; userIds: string[]; mine: boolean; first: number }>();
    for (const x of [...slots].sort((a, b) => a.at - b.at || a.s - b.s)) {
      if (!x.e) continue;
      let g = groups.get(x.e);
      if (!g) groups.set(x.e, (g = { emoji: x.e, userIds: [], mine: false, first: x.at }));
      g.userIds.push(x.u);
      if (x.u === me) g.mine = true;
    }
    const out: Pick<MessageView, 'reactions' | 'myReaction'> = {};
    if (groups.size) out.reactions = [...groups.values()].sort((a, b) => b.userIds.length - a.userIds.length || a.first - b.first).map(({ emoji, userIds, mine: m }) => ({ emoji, userIds, mine: m }));
    const own = mine ? mine.e : slots.find((x) => x.u === me)?.e;
    if (own) out.myReaction = { emoji: own, pending: !!mine };
    return out;
  }

  private view(rec: MessageRecord, ov: Map<string, { e: string; at: number; ordinal: number }>): MessageView {
    const members = [...(this.c.members.get(rec.chatId)?.values() ?? [])];
    return {
      ...this.reactionFields(rec, ov),
      key: `${rec.chatId}:${rec.seq}`,
      chatId: rec.chatId,
      seq: rec.seq,
      clientMsgId: rec.clientMsgId,
      senderUserId: rec.senderUserId,
      outgoing: rec.outgoing,
      ts: rec.ts,
      kind: rec.kind,
      body: rec.body,
      state: rec.state,
      reason: rec.reason,
      deleted: rec.deleted === 'all' ? true : undefined,
      status: rec.outgoing ? outgoingStatus(rec.seq, members, this.c.session.userId) : undefined,
    };
  }

  private outboxView(o: OutboxRecord): MessageView {
    return { key: `pending:${o.clientMsgId}`, chatId: o.chatId, seq: null, clientMsgId: o.clientMsgId, senderUserId: this.c.session.userId, outgoing: true, ts: o.createdAt, kind: o.body.t, body: o.body, state: 'ok', status: o.state === 'failed' ? 'failed' : 'pending', failure: o.failure };
  }

  private outboxViews(chatId: string): MessageView[] {
    return this.c.outbox.chatItems(chatId).filter((o) => !isHiddenRow({ kind: o.body.t, body: o.body })).map((o) => this.outboxView(o));
  }

  async loadLatest(chatId: string, n: number): Promise<MessagePage> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    // Snapshot the outbox BEFORE reading the store: a message moving outbox -> store in between then shows up in both and is
    // de-duplicated below, instead of vanishing from this page.
    const pending = this.outboxViews(chatId);
    const { rows, hasMore } = await this.visibleDesc(chatId, undefined, n);
    const kept = rows.slice(0, n);
    const ids = new Set(kept.map((r) => r.clientMsgId));
    const ov = this.pendingReactions(chatId);
    const stored = kept.reverse().map((r) => this.view(r, ov));
    return { messages: [...stored, ...pending.filter((p) => !ids.has(p.clientMsgId))], hasMore };
  }

  async findView(chatId: string, clientMsgId: string): Promise<MessageView | null> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    if (typeof clientMsgId !== 'string' || clientMsgId.length > 64) return null;
    const ob = this.c.outbox.get(clientMsgId);
    if (ob && ob.chatId === chatId && !isHiddenRow({ kind: ob.body.t, body: ob.body })) return this.outboxView(ob);
    const r = await this.c.store.findMessageByClientId(chatId, clientMsgId);
    if (!r || r.deleted === 'me' || isHiddenRow(r)) return null;
    return this.view(r, this.pendingReactions(chatId));
  }

  /** One card event row (`todo_op` / `vote`) of the chat: still queued (seq null, status pending / failed) or stored. null for anything else. */
  async findEvent(chatId: string, clientMsgId: string): Promise<MessageView | null> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    if (typeof clientMsgId !== 'string' || clientMsgId.length > 64) return null;
    const ob = this.c.outbox.get(clientMsgId);
    if (ob && ob.chatId === chatId) return EVENT_KINDS.has(ob.body.t) ? this.outboxView(ob) : null;
    const r = await this.c.store.findMessageByClientId(chatId, clientMsgId);
    return r && r.state === 'ok' && !r.deleted && EVENT_KINDS.has(r.kind) ? this.view(r, new Map()) : null;
  }

  /**
   * Stored card event rows newer than `upTo`, ascending, found by walking the history newest -> oldest and reading at most `maxScan` rows
   * (a safety net for features that fold events: the live feed is the `stored` event). `newest` = highest stored seq read (any kind), the
   * caller's next `upTo`; `capped` = the scan stopped at `maxScan` before reaching `upTo`.
   */
  async scanEvents(chatId: string, upTo: number, maxScan: number): Promise<{ rows: (MessageView & { senderDevice: string })[]; newest: number; capped: boolean }> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    const found: MessageRecord[] = [];
    let before: number | undefined;
    let newest = 0;
    let scanned = 0;
    let capped = false;
    for (;;) {
      const rows = await this.c.store.queryMessages(chatId, { beforeSeq: before, limit: 250, order: 'desc' });
      if (!rows.length) break;
      let reached = false;
      for (const r of rows) {
        if (r.seq <= upTo) {
          reached = true;
          break;
        }
        newest = Math.max(newest, r.seq);
        scanned++;
        if (r.state === 'ok' && !r.deleted && EVENT_KINDS.has(r.kind)) found.push(r);
      }
      if (reached || rows.length < 250) break;
      if (scanned >= maxScan) {
        capped = true;
        break;
      }
      before = rows[rows.length - 1]!.seq;
    }
    const ov = new Map<string, { e: string; at: number; ordinal: number }>();
    return { rows: found.sort((a, b) => a.seq - b.seq).map((r) => ({ ...this.view(r, ov), senderDevice: r.senderDevice })), newest, capped };
  }

  async loadBefore(chatId: string, beforeSeq: number, n: number): Promise<MessagePage> {
    if (!this.c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    const { rows, hasMore } = await this.visibleDesc(chatId, beforeSeq, n);
    const ov = this.pendingReactions(chatId);
    return { messages: rows.slice(0, n).reverse().map((r) => this.view(r, ov)), hasMore };
  }

  async setDraft(chatId: string, text: string): Promise<void> {
    const c = this.c;
    if (!c.chats.has(chatId)) throw new EngineError('NOT_FOUND');
    if ((c.drafts.get(chatId) ?? '') === text) return;
    if (text) {
      c.drafts.set(chatId, text);
      await c.apply([put('drafts', { chatId, text, updatedAt: c.now() })]);
    } else {
      c.drafts.delete(chatId);
      await c.apply([del('drafts', chatId)]);
    }
    c.emitChats(chatId);
  }

  stop(): void {
    for (const id of [...this.watch.keys()]) this.disarmWatchdog(id);
    for (const t of this.readTimers.values()) this.c.timers.clearTimeout(t);
    this.readTimers.clear();
    this.c.timers.clearTimeout(this.ackTimer);
    this.c.timers.clearTimeout(this.flushTimer);
    this.ackTimer = undefined;
    this.c.profsync.stop();
  }
}
