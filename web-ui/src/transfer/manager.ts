/**
 * Direct transfers of one browser tab (docs/TRANSFER.md): the offers this tab made (it must stay open to serve them), the running
 * sessions and their views. Everything the page needs is injected, so the logic is testable without a browser or an engine.
 */
import { signal } from '@preact/signals';
import type { CallChannel, CallRole } from '../crypto/calls';
import { type Signal, decodeSignal } from '../calls/signals';
import type { SaveSink } from '../media/filesink';
import type { XferBody } from '../engine/body';
import { MAX_ACTIVE, isXferCallId, parseXferCallId, xferCallId } from './proto';
import { type SessionDeps, TransferSession } from './session';
import { loadSaved, saveTerminal } from './saved';
import type { XferView } from './types';

export interface ManagerDeps extends Omit<SessionDeps, 'sendRelay'> {
  /** hand a sealed frame for `toUser` to the relay; false = offline */
  sendRelay(toUser: string, callId: string, blob: Uint8Array): boolean;
  /** a fresh random id + 32 byte key */
  newIds(): { xferId: string; key: Uint8Array };
  toB64(b: Uint8Array): string;
  fromB64(s: string): Uint8Array;
  /** a fresh random attempt tag (8 url-safe characters) */
  newAttempt(): string;
  /** the channel for this relay call id and role, or null when the peer's identity key is unknown or changed */
  makeChannel(a: { callId: string; key: Uint8Array; role: CallRole; peerUserId: string }): CallChannel | null;
  /** queue the offer message in the chat; resolves with its clientMsgId */
  sendOffer(chatId: string, body: XferBody): Promise<string>;
}

interface Offer {
  file: Blob;
  chatId: string;
  peerUserId: string;
  body: XferBody;
}

export const xferViews = signal<Record<string, XferView>>({});

export class TransferManager {
  private offers = new Map<string, Offer>();
  private sessions = new Map<string, TransferSession>();
  /** frames seen per id in the last minute while nothing runs: a flood stops being looked at */
  private lobbyHits = new Map<string, number[]>();
  /** relay call ids (attempts) of each offer that were already served: a captured `accept` replayed later starts nothing */
  private served = new Map<string, Set<string>>();

  constructor(private readonly d: ManagerDeps) {}

  private put(id: string, v: XferView): void {
    xferViews.value = { ...xferViews.peek(), [id]: v };
  }

  get activeCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.active) n++;
    return n;
  }

  /** Sender: announce a file to the peer of a direct chat. The file stays referenced here until it is withdrawn or the tab closes. */
  async offer(chatId: string, peerUserId: string, file: File, name: string): Promise<string> {
    const { xferId, key } = this.d.newIds();
    const body: XferBody = { v: 1, t: 'xfer', xferId, key: this.d.toB64(key), name, size: file.size };
    this.offers.set(xferId, { file, chatId, peerUserId, body });
    this.put(xferId, { phase: 'offered', bytes: 0, size: file.size, via: null, speed: 0 });
    try {
      await this.d.sendOffer(chatId, body);
    } catch (e) {
      this.offers.delete(xferId);
      const v = { ...xferViews.peek() };
      delete v[xferId];
      xferViews.value = v;
      throw e;
    }
    return xferId;
  }

  /** True while this tab can still serve the offer (the file is in memory). */
  canServe(xferId: string): boolean {
    return this.offers.has(xferId);
  }

  /** Sender: stop offering (cancel, or the message was deleted). A running transfer is cancelled too. */
  withdraw(xferId: string): void {
    this.sessions.get(xferId)?.cancel();
    if (this.offers.delete(xferId)) {
      saveTerminal(xferId, 'canceled');
      if (!this.sessions.has(xferId)) this.put(xferId, { phase: 'canceled', bytes: 0, size: xferViews.peek()[xferId]?.size ?? 0, via: null, speed: 0 });
    }
  }

  /** Receiver: the user pressed Accept. `sink` was opened inside that click. Returns false when the transfer cannot start. */
  accept(m: { body: XferBody; senderUserId: string }, sink: SaveSink): boolean {
    const b = m.body;
    const prev = this.sessions.get(b.xferId);
    if (prev?.active) {
      void sink.abort(); // a second tap on Accept: its save target is not needed
      return false;
    }
    if (this.activeCount >= MAX_ACTIVE) {
      void sink.abort();
      return false;
    }
    let key: Uint8Array;
    try {
      key = this.d.fromB64(b.key);
    } catch {
      void sink.abort();
      return false;
    }
    const callId = xferCallId(b.xferId, this.d.newAttempt());
    const channel = this.d.makeChannel({ callId, key, role: 'callee', peerUserId: m.senderUserId });
    if (!channel) {
      void sink.abort();
      return false;
    }
    this.run('recv', b.xferId, callId, b.size, channel, m.senderUserId, { sink });
    return true;
  }

  /** Receiver: say no. */
  decline(m: { body: XferBody; senderUserId: string }): void {
    const b = m.body;
    saveTerminal(b.xferId, 'declined');
    this.put(b.xferId, { phase: 'declined', bytes: 0, size: b.size, via: null, speed: 0 });
    try {
      const key = this.d.fromB64(b.key);
      const callId = xferCallId(b.xferId, this.d.newAttempt());
      const ch = this.d.makeChannel({ callId, key, role: 'callee', peerUserId: m.senderUserId });
      if (!ch) return;
      void ch.seal(new TextEncoder().encode(JSON.stringify({ t: 'decline' } satisfies Signal))).then((blob) => this.d.sendRelay(m.senderUserId, callId, blob));
    } catch {
      /* the other side learns it by timeout */
    }
  }

  cancel(xferId: string): void {
    const s = this.sessions.get(xferId);
    if (s?.active) s.cancel();
    else if (this.offers.has(xferId)) this.withdraw(xferId);
  }

  private run(role: 'send' | 'recv', xferId: string, callId: string, size: number, channel: CallChannel, peer: string, extra: { file?: Blob; sink?: SaveSink }): TransferSession {
    const s: TransferSession = new TransferSession({
      role,
      xferId,
      callId,
      size,
      channel,
      deps: { ...this.d, sendRelay: (id, blob) => this.d.sendRelay(peer, id, blob) },
      ...extra,
      onChange: (v) => this.put(xferId, v),
      onEnd: (v) => {
        // a newer attempt may already own the slot
        if (this.sessions.get(xferId) === s) this.sessions.delete(xferId);
        if (s.abandoned) return;
        if (v.phase === 'done') saveTerminal(xferId, 'done');
        else if (v.phase === 'declined' || v.phase === 'canceled') saveTerminal(xferId, v.phase);
        // a failed attempt can be retried: a sender keeps the file offered
      },
    });
    this.sessions.set(xferId, s);
    this.put(xferId, s.view);
    s.start();
    return s;
  }

  /** A relay frame whose call id starts with `xf:`. */
  async onRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): Promise<void> {
    if (!isXferCallId(f.callId)) return;
    const parsed = parseXferCallId(f.callId);
    if (!parsed) return;
    const id = parsed.xferId;
    const live = this.sessions.get(id);
    if (live?.active && live.callId === f.callId) {
      await live.onFrame(f.blob);
      return;
    }
    // not the running attempt: only a sender with the file can be (re)started, and only by the peer's signed `accept` of a NEW attempt
    const offer = this.offers.get(id);
    if (!offer || offer.peerUserId !== f.fromUser) return;
    if (this.flood(id)) return;
    let key: Uint8Array;
    try {
      key = this.d.fromB64(offer.body.key);
    } catch {
      return;
    }
    const channel = this.d.makeChannel({ callId: f.callId, key, role: 'caller', peerUserId: offer.peerUserId });
    if (!channel) return;
    let sig: Signal | null;
    try {
      sig = decodeSignal(await channel.open(f.blob));
    } catch {
      return; // forged, or sealed for another attempt
    }
    if (!sig) return;
    if (sig.t === 'decline') {
      saveTerminal(id, 'declined');
      this.put(id, { phase: 'declined', bytes: 0, size: offer.body.size, via: null, speed: 0 });
      return;
    }
    if (sig.t !== 'accept') return;
    const done = this.served.get(id) ?? new Set<string>();
    if (done.has(f.callId)) return; // this attempt was served before: a replay
    done.add(f.callId);
    if (done.size > 32) done.delete(done.values().next().value as string);
    this.served.set(id, done);
    const cur = this.sessions.get(id);
    if (cur?.active) {
      if (cur.callId === f.callId) return; // a repeated accept of the running attempt
      cur.abandon(); // the receiver started over (its page was reloaded or it tapped Try again): the old attempt is dead
    }
    if (this.activeCount >= MAX_ACTIVE) return;
    this.run('send', id, f.callId, offer.body.size, channel, offer.peerUserId, { file: offer.file });
  }

  private flood(id: string): boolean {
    const now = this.d.now();
    const hits = (this.lobbyHits.get(id) ?? []).filter((t) => now - t < 60_000);
    hits.push(now);
    this.lobbyHits.set(id, hits);
    return hits.length > 30;
  }

  /** The tab is going away (lock, logout): end everything. */
  shutdown(): void {
    for (const s of this.sessions.values()) s.cancel();
    this.sessions.clear();
    this.offers.clear();
  }
}

export { loadSaved };
