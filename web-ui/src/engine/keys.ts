/**
 * Sender/receiver key management: sender chain state (persisted encrypted BEFORE use), rotation policy,
 * SKD distribution via send_dm, incoming SKD handling with the rewind rule.
 */
import {
  type Bytes,
  CryptoError,
  ReceiverChain,
  SKD_WIRE_LEN,
  SenderChain,
  ctEqual,
  openMessage,
  parseEnvelopeHeader,
  installSkd,
  openSkd,
  sealSkd,
  shouldInstallSkd,
  verifySignedPrekey,
} from '../crypto';
import { concat, readU32, wipe } from '../crypto/bytes';
import type { ServerFrame } from '../api/types';
import { ApiError } from './errors';
import { type StoreOp, put, del } from '../store/types';
import type { Ctx } from './ctx';
import type { RotationReason } from './types';
import { Mutex, b64, unb64, unhex, uuidToBytes } from './util';
import { dec, enc } from './text';

export interface SenderState {
  chain: SenderChain;
  createdAt: number;
  /** Messages sealed with this chain (rotation policy). */
  count: number;
  /**
   * Chain key at rotation time, kept ONLY until every member present at that moment received the SKD
   * (so an SKD delayed by being offline still lets them read messages sealed meanwhile). Wiped afterwards.
   */
  start?: { n: number; ck: Bytes; recipients: string[] };
  /** deviceIds that were sent the SKD for the current skId. */
  distributed: Set<string>;
}

export const MAX_CHAINS_PER_SENDER = 3;
const BUNDLE_MAX_AGE_MS = 24 * 3600 * 1000;
export const TRUSTED_FOR_SEND = new Set(['verified', 'vouched', 'unverified']);

export const senderLabel = (chatId: string): string => `sender:${chatId}`;
export const recvPrefix = (chatId: string, dev: string): string => `recv:${chatId}:${dev}:`;
export const recvLabel = (chatId: string, dev: string, skId: number): string => recvPrefix(chatId, dev) + String(skId).padStart(10, '0');

export type DmResult = 'done' | 'hold' | 'drop';

const MAX_HELD_DMS = 500;

export class KeyService {
  readonly senders = new Map<string, SenderState>();
  private readonly dmMu = new Mutex();
  private readonly held = new Map<number, Extract<ServerFrame, { t: 'dm' }>>();
  private readonly ackIds = new Set<number>();
  private ackTimer: unknown;

  constructor(private readonly c: Ctx) {}

  // ---- sender state -----------------------------------------------------------------------

  async loadSender(chatId: string): Promise<SenderState | undefined> {
    const cached = this.senders.get(chatId);
    if (cached && !this.c.rereadSender) return cached;
    const rec = await this.c.store.getSecret(senderLabel(chatId));
    if (!rec) return undefined;
    const j = JSON.parse(dec.decode(await this.c.session.open(senderLabel(chatId), rec.blob))) as {
      chain: string;
      createdAt: number;
      count: number;
      start?: { n: number; ck: string; recipients: string[] };
      distributed: string[];
    };
    const st: SenderState = {
      chain: SenderChain.deserialize(unb64(j.chain)),
      createdAt: j.createdAt,
      count: j.count,
      start: j.start ? { n: j.start.n, ck: unb64(j.start.ck), recipients: j.start.recipients } : undefined,
      distributed: new Set(j.distributed),
    };
    this.senders.set(chatId, st);
    return st;
  }

  async senderOp(chatId: string, st: SenderState): Promise<StoreOp> {
    const ser = st.chain.serialize();
    const json = enc.encode(
      JSON.stringify({
        chain: b64(ser),
        createdAt: st.createdAt,
        count: st.count,
        start: st.start ? { n: st.start.n, ck: b64(st.start.ck), recipients: st.start.recipients } : undefined,
        distributed: [...st.distributed],
      }),
    );
    wipe(ser);
    const blob = await this.c.session.seal(senderLabel(chatId), json);
    wipe(json);
    return put('secrets', { key: senderLabel(chatId), blob });
  }

  /** Devices that should receive our SKD: active non-self members whose identity we trust. */
  targetMembers(chatId: string): { userId: string; deviceId: string }[] {
    const out: { userId: string; deviceId: string }[] = [];
    for (const m of this.c.activeMembers(chatId)) {
      if (m.userId === this.c.session.userId) continue;
      const ct = this.c.contacts.get(m.userId);
      if (!ct || ct.pendingChange || !TRUSTED_FOR_SEND.has(ct.trust) || ct.deviceId !== m.deviceId || !this.c.chatsvc.isChatTrusted(chatId, m.userId)) continue;
      out.push({ userId: m.userId, deviceId: m.deviceId });
    }
    return out;
  }

  /** Devices that are active members now, except ourselves, rejected contacts and contacts with an unaccepted key change. */
  private startRecipients(chatId: string): string[] {
    const out: string[] = [];
    for (const m of this.c.activeMembers(chatId)) {
      if (m.userId === this.c.session.userId) continue;
      const ct = this.c.contacts.get(m.userId);
      if (ct && (ct.pendingChange || ct.trust === 'rejected' || ct.deviceId !== m.deviceId)) continue;
      out.push(m.deviceId);
    }
    return out;
  }

  /** New chain (in memory; the caller persists via senderOp together with whatever else changes). */
  newSender(chatId: string, previous?: SenderState): SenderState {
    const chain = SenderChain.create();
    const snap = chain.snapshot();
    // Every ACTIVE member (not only the ones trusted right now) is owed what this chain seals from its first counter: a member that is in the
    // group but that we have not vouched for yet (a joiner meeting the existing members through the inviter's vouch) gets the SKD later,
    // from CK_start, once trusted. Snapshotting the current counter instead would make everything sealed in between undecryptable
    // for it (REPLAY). Members that join after this point are not listed: they start at the then-current counter (no history).
    const recipients = this.startRecipients(chatId);
    if (previous) {
      previous.chain.destroy();
      if (previous.start) wipe(previous.start.ck);
    }
    const st: SenderState = {
      chain,
      createdAt: this.c.now(),
      count: 0,
      start: recipients.length ? { n: snap.n, ck: snap.ck, recipients } : undefined,
      distributed: new Set(),
    };
    if (!recipients.length) wipe(snap.ck);
    this.senders.set(chatId, st);
    return st;
  }

  rotationDue(st: SenderState): RotationReason | null {
    const r = this.c.o.rotation;
    if (st.count >= (r?.maxMessages ?? 1000)) return 'periodic-count';
    if (this.c.now() - st.createdAt >= (r?.maxAgeMs ?? 7 * 86_400_000)) return 'periodic-time';
    return null;
  }

  /**
   * The user explicitly accepted (TOFU) a member nobody vouched for: it starts at the CURRENT counter, not at the chain start, so accepting
   * somebody never hands over what was sealed while they were only announced. Vouched / proven members keep the chain-start rights (see newSender).
   */
  async forgoStart(chatId: string, deviceId: string): Promise<void> {
    await this.c.locks.run(chatId, async () => {
      const st = await this.loadSender(chatId);
      if (!st?.start || !st.start.recipients.includes(deviceId) || st.distributed.has(deviceId)) return;
      st.start.recipients = st.start.recipients.filter((d) => d !== deviceId);
      if (st.start.recipients.length === 0) {
        wipe(st.start.ck);
        st.start = undefined;
      }
      await this.c.applyActive([await this.senderOp(chatId, st)]);
    });
  }

  /** Rotate now (mandatory on removal/leave/rollback/key change), persist, then distribute. */
  async rotateNow(chatId: string, reason: RotationReason): Promise<void> {
    if (!this.c.isActive()) return;
    await this.c.locks.run(chatId, async () => {
      const chat = this.c.chats.get(chatId);
      if (!chat || chat.state !== 'active') return;
      const prev = await this.loadSender(chatId);
      const st = this.newSender(chatId, prev);
      await this.c.applyActive([await this.senderOp(chatId, st)]);
      this.c.events.emit('rotation', { chatId, reason, skId: st.chain.skId });
    });
    await this.distribute(chatId);
  }

  // ---- bundles ---------------------------------------------------------------------------------

  /** Make sure the contact has a recent, signature-checked signed prekey cached. Returns false if unavailable. */
  async ensureBundle(userId: string, force = false): Promise<boolean> {
    const c = this.c.contacts.get(userId);
    if (!c) return false;
    if (!force && c.spk && this.c.now() - c.spk.fetchedAt < BUNDLE_MAX_AGE_MS) return true;
    if (!this.c.online()) return !!c.spk;
    try {
      const b = await this.c.api.getBundle(c.deviceId);
      return this.acceptBundle(userId, b);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      return !!c.spk;
    }
  }

  /** Validate a bundle against the CONTACT's trusted key and cache its prekey. */
  async acceptBundle(userId: string, b: { userId: string; deviceId: string; identityPub: string; spk: { keyId: number; pub: string; sig: string } }): Promise<boolean> {
    const c = this.c.contacts.get(userId);
    if (!c || b.userId !== userId) return false;
    let ik: Bytes, pub: Bytes, sig: Bytes;
    try {
      ik = unb64(b.identityPub);
      pub = unb64(b.spk.pub);
      sig = unb64(b.spk.sig);
    } catch {
      return false;
    }
    if (b.deviceId !== c.deviceId || !ctEqual(ik, c.identityPub)) return false; // key changes are detected by chat_state handling
    if (!(await verifySignedPrekey(ik, uuidToBytes(b.deviceId), b.spk.keyId, pub, sig))) return false;
    const cur = this.c.contacts.get(userId);
    if (!cur) return false;
    const next = { ...cur, spk: { keyId: b.spk.keyId, pub, sig, fetchedAt: this.c.now() } };
    this.c.contacts.set(userId, next);
    await this.c.apply([put('contacts', next)]);
    return true;
  }

  // ---- distribution ----------------------------------------------------------------------------

  /** Cheap pre-check for hot paths: false only when the sender chain is already in memory and every target device holds it (distribute() would do nothing). */
  distributionOwed(chatId: string): boolean {
    const st = this.senders.get(chatId);
    if (!st || st.start || this.c.rereadSender) return true;
    return this.targetMembers(chatId).some((t) => !st.distributed.has(t.deviceId));
  }

  /** Send our SKD to every trusted active member device that has not received this skId. No-op while offline. */
  async distribute(chatId: string): Promise<void> {
    if (!this.c.online() || !this.c.isActive()) return;
    const chat = this.c.chats.get(chatId);
    if (!chat || chat.state !== 'active') return;
    const pre = await this.loadSender(chatId);
    if (!pre) return;
    for (const t of this.targetMembers(chatId)) {
      if (!pre.distributed.has(t.deviceId)) await this.ensureBundle(t.userId); // network outside the chat lock
    }
    await this.c.locks.run(chatId, async () => {
      // read inside the lock (a pre-lock loadSender may have swapped the cached object with a stale re-read)
      const st = await this.loadSender(chatId);
      if (!st || !this.c.online()) return;
      let changed = false;
      for (const t of this.targetMembers(chatId)) {
        if (st.distributed.has(t.deviceId)) continue;
        const ct = this.c.contacts.get(t.userId);
        if (!ct?.spk) continue;
        const useStart = !!st.start && st.start.recipients.includes(t.deviceId);
        const snap = useStart ? { skId: st.chain.skId, n: st.start!.n, ck: st.start!.ck } : st.chain.snapshot();
        try {
          const wire = await sealSkd({
            senderIdentityKey: this.c.session.identity.privateKey,
            chatId: uuidToBytes(chatId),
            senderDev: this.c.session.deviceIdBytes,
            recipientDev: uuidToBytes(t.deviceId),
            recipientIkPub: ct.identityPub,
            recipientSpkId: ct.spk.keyId,
            recipientSpkPub: ct.spk.pub,
            recipientSpkSig: ct.spk.sig,
            skId: snap.skId,
            nStart: snap.n,
            ck: snap.ck,
          });
          await this.c.pacer.take();
          if (!this.c.isActive()) return;
          if (this.c.send({ t: 'send_dm', toDevice: t.deviceId, chatId, payload: b64(wire), ref: `skd:${chatId}:${t.deviceId}` })) {
            st.distributed.add(t.deviceId);
            changed = true;
          }
        } catch (e) {
          if (e instanceof CryptoError) this.c.events.emit('error', { code: e.code, message: 'could not seal sender key for a member', chatId });
          else throw e;
        } finally {
          if (!useStart) wipe(snap.ck);
        }
      }
      if (st.start) {
        const active = new Set(this.c.activeMembers(chatId).map((m) => m.deviceId));
        const open = st.start.recipients.filter((d) => active.has(d) && !st.distributed.has(d));
        if (open.length === 0) {
          wipe(st.start.ck);
          st.start = undefined;
          changed = true;
        }
      }
      if (changed) await this.c.applyActive([await this.senderOp(chatId, st)]);
    });
  }

  /** A send_dm was refused: allow a later retry for that device. */
  async undistribute(chatId: string, deviceId: string): Promise<void> {
    await this.c.locks.run(chatId, async () => {
      const st = this.senders.get(chatId);
      if (st?.distributed.delete(deviceId)) await this.c.applyActive([await this.senderOp(chatId, st)]);
    });
  }

  // ---- receiver chains -------------------------------------------------------------------------

  async loadRecv(chatId: string, dev: string, skId: number): Promise<{ state: Bytes; installedAt: number } | undefined> {
    const label = recvLabel(chatId, dev, skId);
    const rec = await this.c.store.getSecret(label);
    if (!rec) return undefined;
    const plain = await this.c.session.open(label, rec.blob);
    const installedAt = Number(new DataView(plain.buffer, plain.byteOffset, 8).getBigUint64(0));
    return { state: plain.slice(8), installedAt };
  }

  async recvOp(chatId: string, dev: string, skId: number, state: Uint8Array, installedAt: number): Promise<StoreOp> {
    const hdr = new Uint8Array(8);
    new DataView(hdr.buffer).setBigUint64(0, BigInt(installedAt));
    const plain = concat(hdr, state);
    const blob = await this.c.session.seal(recvLabel(chatId, dev, skId), plain);
    wipe(plain);
    return put('secrets', { key: recvLabel(chatId, dev, skId), blob });
  }

  /** Ops deleting the oldest chains of this sender beyond the cap (keeps current + the two previous). */
  private async pruneOps(chatId: string, dev: string, keepKey: string): Promise<StoreOp[]> {
    const keys = await this.c.store.listSecretKeys(recvPrefix(chatId, dev));
    if (keys.length < MAX_CHAINS_PER_SENDER) return [];
    const aged: { key: string; at: number }[] = [];
    for (const key of keys) {
      if (key === keepKey) continue;
      const r = await this.loadRecvByLabel(key);
      aged.push({ key, at: r ?? 0 });
    }
    aged.sort((a, b) => b.at - a.at);
    return aged.slice(MAX_CHAINS_PER_SENDER - 1).map((a) => del('secrets', a.key));
  }

  private async loadRecvByLabel(label: string): Promise<number | undefined> {
    const rec = await this.c.store.getSecret(label);
    if (!rec) return undefined;
    try {
      const plain = await this.c.session.open(label, rec.blob);
      return Number(new DataView(plain.buffer, plain.byteOffset, 8).getBigUint64(0));
    } catch {
      return undefined;
    }
  }

  /**
   * Incoming SKD. 'hold': cannot be processed yet (chat/sender/trust unknown), keep it unacked.
   * 'drop': definitively unusable, ack so the server frees it. 'done': installed or harmlessly ignored.
   */
  async handleDm(f: Extract<ServerFrame, { t: 'dm' }>): Promise<DmResult> {
    if (this.c.archive.isDeleted(f.chatId)) return 'drop'; // chat deleted on this device: free the server's copy, keep nothing
    const chat = this.c.chats.get(f.chatId);
    if (!chat) return 'hold';
    if (chat.state !== 'active') return 'drop';
    // A `dm` frame has no server time, so a sender key from the device BEFORE a verified move can never be bounded by the move: it is not accepted
    // (the contact's new device distributes its own key after the move).
    const mem = [...(this.c.members.get(f.chatId)?.values() ?? [])].find((m) => m.deviceId === f.from);
    if (!mem) return 'hold';
    if (mem.left) return 'drop';
    const ct = this.c.contacts.get(mem.userId);
    if (!ct) return 'hold';
    if (ct.trust === 'rejected') return 'drop';
    if (ct.pendingChange || ct.trust === 'awaiting' || ct.deviceId !== f.from || !this.c.chatsvc.isChatTrusted(f.chatId, mem.userId)) return 'hold';
    let wire: Bytes;
    try {
      wire = unb64(f.payload);
    } catch {
      return 'drop';
    }
    if (wire.length !== SKD_WIRE_LEN) return 'drop';
    const spk = this.c.session.spkById(readU32(wire, 50));
    if (!spk) {
      this.c.events.emit('error', { code: 'SKD_NO_PREKEY', message: 'sender key addressed to an unknown prekey', chatId: f.chatId });
      return 'drop';
    }
    let skd;
    try {
      skd = await openSkd({
        recipientSpkPrivateKey: spk.privateKey,
        recipientSpkPub: spk.pub,
        recipientSpkId: spk.keyId,
        recipientDev: this.c.session.deviceIdBytes,
        senderIkPub: ct.identityPub,
        expectedChatId: uuidToBytes(f.chatId),
        expectedSenderDev: uuidToBytes(f.from),
        wire,
      });
    } catch (e) {
      this.c.events.emit('error', { code: e instanceof CryptoError ? e.code : 'INTERNAL', message: 'sender key rejected', chatId: f.chatId });
      return 'drop';
    }
    await this.c.locks.run(f.chatId, async () => {
      const cur = await this.loadRecv(f.chatId, f.from, skd.skId);
      const existing = cur ? ReceiverChain.deserialize(cur.state) : undefined;
      if (!shouldInstallSkd(existing, skd)) {
        existing?.destroy();
        return;
      }
      const chain = installSkd(existing, skd);
      existing?.destroy();
      const ops = [await this.recvOp(f.chatId, f.from, skd.skId, chain.serialize(), this.c.now()), ...(await this.pruneOps(f.chatId, f.from, recvLabel(f.chatId, f.from, skd.skId)))];
      chain.destroy();
      wipe(skd.ck);
      await this.c.apply(ops);
    });
    return 'done';
  }

  /** Entry point for `dm` frames: serialised; acks (coalesced) once installed or definitively unusable. */
  async receiveDm(f: Extract<ServerFrame, { t: 'dm' }>): Promise<void> {
    // Retries run OUTSIDE the dm mutex: they can lead back here (vouch -> onAccepted -> drainHeld) and would deadlock.
    const retry = await this.dmMu.run(async () => {
      const r = await this.handleDm(f).catch((e: unknown) => {
        this.c.events.emit('error', { code: 'INTERNAL', message: `dm handling failed: ${e instanceof Error ? e.name : 'error'}`, chatId: f.chatId });
        return 'hold' as DmResult;
      });
      if (r === 'hold') {
        if (this.held.size < MAX_HELD_DMS || this.held.has(f.id)) this.held.set(f.id, f);
        return false;
      }
      this.held.delete(f.id);
      this.queueAck(f.id);
      return r === 'done';
    });
    if (retry) await this.c.msgs.retryPending(f.chatId);
  }

  hasHeld(): boolean {
    return this.held.size > 0;
  }

  /** Retry held dms after chats/trust changed. */
  async drainHeld(): Promise<void> {
    const chats = await this.dmMu.run(async () => {
      const out = new Set<string>();
      for (const f of [...this.held.values()]) {
        const r = await this.handleDm(f).catch(() => 'hold' as DmResult);
        if (r === 'hold') continue;
        this.held.delete(f.id);
        this.queueAck(f.id);
        if (r === 'done') out.add(f.chatId);
      }
      return out;
    });
    for (const chatId of chats) await this.c.msgs.retryPending(chatId);
  }

  /** The chat was erased locally: forget its in-memory sender chain and any held dms for it. */
  forgetChat(chatId: string): void {
    const st = this.senders.get(chatId);
    if (st) {
      st.chain.destroy();
      if (st.start) wipe(st.start.ck);
      this.senders.delete(chatId);
    }
    for (const [id, f] of this.held) if (f.chatId === chatId) this.held.delete(id);
  }

  clearHeld(): void {
    this.held.clear();
  }

  /** Drop all in-memory key material (lock()). */
  reset(): void {
    for (const st of this.senders.values()) {
      st.chain.destroy();
      if (st.start) wipe(st.start.ck);
    }
    this.senders.clear();
    this.held.clear();
    this.ackIds.clear();
  }

  private queueAck(id: number): void {
    this.ackIds.add(id);
    if (this.ackTimer) return;
    this.ackTimer = this.c.timers.setTimeout(() => {
      this.ackTimer = undefined;
      this.flushDmAcks();
    }, this.c.o.ackDebounceMs ?? 100);
  }

  flushDmAcks(): void {
    if (!this.ackIds.size || !this.c.online()) return;
    const ids = [...this.ackIds].slice(0, 500);
    if (this.c.send({ t: 'dm_ack', ids })) for (const id of ids) this.ackIds.delete(id);
    if (this.ackIds.size && !this.ackTimer) {
      this.ackTimer = this.c.timers.setTimeout(() => {
        this.ackTimer = undefined;
        this.flushDmAcks();
      }, this.c.o.ackDebounceMs ?? 100);
    }
  }

  /** Create the sender chain for a chat if none exists yet (chat create / join). */
  async ensureSender(chatId: string): Promise<SenderState> {
    return this.c.locks.run(chatId, async () => {
      const cur = await this.loadSender(chatId);
      if (cur) return cur;
      const st = this.newSender(chatId);
      await this.c.applyActive([await this.senderOp(chatId, st)]);
      return st;
    });
  }

  /** TEST/diagnostic: try to open an envelope with whatever chains this device holds (for removal/late-join assertions). */
  async tryOpenWithHeldKeys(chatId: string, senderDevice: string, envelope: Uint8Array, senderIk: Uint8Array, clientMsgId: string): Promise<'opened' | string> {
    try {
      const { skId } = parseEnvelopeHeader(envelope);
      const cur = await this.loadRecv(chatId, senderDevice, skId);
      if (!cur) return 'NO_CHAIN';
      const chain = ReceiverChain.deserialize(cur.state);
      await openMessage({ senderIkPub: senderIk, context: { chatId: uuidToBytes(chatId), senderDev: uuidToBytes(senderDevice), clientMsgId: uuidToBytes(clientMsgId) }, chain, envelope });
      return 'opened';
    } catch (e) {
      return e instanceof CryptoError ? e.code : 'INTERNAL';
    }
  }

  /** hex fingerprint -> bytes helper for vouch checks. */
  static fpBytes(h: string): Bytes {
    return unhex(h);
  }
}
