/**
 * One direct transfer between two browsers (docs/TRANSFER.md). The sender owns a `Blob`/`File`, the receiver owns a `SaveSink`.
 * Signalling (accept, offer, answer, ice, hangup) goes through the sealed call relay; the bytes go over a data channel and never
 * through the server. Back-pressure everywhere: the sender never has more than HIGH_WATER queued in the channel nor more than WINDOW
 * unconfirmed, and the receiver confirms only what it has WRITTEN, so a slow disk slows the sender instead of filling memory.
 */
import type { CallChannel } from '../crypto/calls';
import { type Signal, MAX_ICE, decodeSignal, encodeSignal } from '../calls/signals';
import { type IceMode, rtcConfig, rtcFallbackConfig } from '../calls/rtc';
import type { TurnCreds } from '../calls/types';
import type { SaveSink } from '../media/filesink';
import {
  ACCEPT_RESEND_MS,
  ACK_EVERY,
  CHUNK,
  CONNECT_MS,
  FINISH_MS,
  HIGH_WATER,
  LOW_WATER,
  READ_BLOCK,
  STALL_MS,
  WAIT_OFFER_MS,
  WINDOW,
  decodeCtl,
  encodeCtl,
} from './proto';
import type { DataChannelLike, FailCode, XferPeer, XferView } from './types';

export interface SessionDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  turn(): Promise<TurnCreds>;
  stun(creds: TurnCreds): readonly string[];
  /** true: the user chose "through the server only": no direct candidates (and so no relay-less path) */
  relayOnly(): boolean;
  createPeer(cfg: RTCConfiguration): XferPeer;
  /** hand a sealed frame to the relay; false = offline */
  sendRelay(callId: string, blob: Uint8Array): boolean;
}

export interface SessionInit {
  role: 'send' | 'recv';
  xferId: string;
  /** relay call id of THIS attempt (see proto.xferCallId) */
  callId: string;
  size: number;
  channel: CallChannel;
  deps: SessionDeps;
  /** sender: the file */
  file?: Blob;
  /** receiver: where the bytes go */
  sink?: SaveSink;
  onChange(v: XferView): void;
  /** called once when the session has ended for any reason */
  onEnd(v: XferView): void;
}

const enc = (s: Signal): Uint8Array => encodeSignal(s);

export class TransferSession {
  private v: XferView;
  private pc: XferPeer | null = null;
  private dc: DataChannelLike | null = null;
  private ended = false;
  private remoteSet = false;
  private pendingIce: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }[] = [];
  private iceBatch: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }[] = [];
  private iceTimer: unknown = null;
  private out: Promise<void> = Promise.resolve();
  private timers = new Set<unknown>();
  private lastProgress: number;
  // sender
  private acked = 0;
  private sent = 0;
  private wake: (() => void) | null = null;
  private finSeen = false;
  // receiver
  private received = 0;
  private written = 0;
  private lastAck = 0;
  private chain: Promise<void> = Promise.resolve();
  private sawStart = false;
  private sawEnd = false;
  private speedAt = 0;
  private speedBytes = 0;
  private gotOffer = false;

  constructor(private readonly o: SessionInit) {
    this.v = { phase: o.role === 'send' ? 'connecting' : 'waiting', bytes: 0, size: o.size, via: null, speed: 0 };
    this.lastProgress = o.deps.now();
  }

  get view(): XferView {
    return this.v;
  }
  get active(): boolean {
    return !this.ended;
  }
  get callId(): string {
    return this.o.callId;
  }
  /** Set when a newer attempt of the same transfer replaced this one (nothing is sent, nothing is remembered). */
  abandoned = false;
  /** Ends this attempt silently because the peer started a new one. */
  abandon(): void {
    if (this.ended) return;
    this.abandoned = true;
    this.finish('canceled');
  }

  // ---- lifecycle ------------------------------------------------------------------------------------------------

  /** Sender: the peer accepted, open the connection. Receiver: tell the sender we are ready and wait for its offer. */
  start(): void {
    if (this.o.role === 'send') {
      this.arm(CONNECT_MS, () => this.fail('connect'));
      void this.openAsSender().catch(() => this.fail('connect'));
    } else {
      this.sendAccept();
      this.arm(WAIT_OFFER_MS, () => !this.gotOffer && this.fail('peer_gone'));
    }
    this.every(5000, () => this.watch());
  }

  private sendAccept(): void {
    if (this.ended || this.gotOffer) return;
    this.signal({ t: 'accept', v: 2 });
    this.arm(ACCEPT_RESEND_MS, () => this.sendAccept());
  }

  cancel(): void {
    if (this.ended) return;
    this.signal({ t: 'hangup' });
    try {
      if (this.dc?.readyState === 'open') this.dc.send(encodeCtl({ t: 'cancel' }));
    } catch {
      /* the channel is going away anyway */
    }
    this.finish('canceled');
  }

  /** A signalling frame from the relay. */
  async onFrame(blob: Uint8Array): Promise<void> {
    if (this.ended) return;
    let plain: Uint8Array;
    try {
      plain = await this.o.channel.open(blob);
    } catch {
      return; // forged, replayed or foreign: dropped silently
    }
    if (this.ended) return;
    const s = decodeSignal(plain);
    if (s) await this.onSignal(s);
  }

  private async onSignal(s: Signal): Promise<void> {
    switch (s.t) {
      case 'decline':
        return this.finish('declined');
      case 'hangup':
        return this.finish('canceled');
      case 'offer':
        if (this.o.role === 'recv' && !this.pc) await this.answer(s.sdp).catch(() => this.fail('connect'));
        return;
      case 'answer':
        if (this.o.role === 'send' && this.pc && !this.remoteSet) {
          try {
            await this.pc.setRemoteDescription({ type: 'answer', sdp: s.sdp });
            this.remoteSet = true;
            await this.flushIce();
          } catch {
            this.fail('connect');
          }
        }
        return;
      case 'ice':
        if (!this.pc) return;
        for (const c of s.c) {
          if (this.remoteSet) void this.pc.addIceCandidate(c).catch(() => undefined);
          else if (this.pendingIce.length < 64) this.pendingIce.push(c);
        }
        return;
      default:
        return; // accept (handled by the manager), busy, ring...: nothing to do inside a running session
    }
  }

  // ---- connection -----------------------------------------------------------------------------------------------

  private async config(): Promise<RTCConfiguration> {
    const creds = await this.o.deps.turn();
    const relayOnly = this.o.deps.relayOnly();
    const mode: IceMode = relayOnly ? 'relay' : 'all';
    // direct first: ICE prefers host/server-reflexive pairs and falls back to the relay only when nothing else connects
    return mode === 'all' ? rtcFallbackConfig(creds, this.o.deps.stun(creds)) : rtcConfig(creds, 'relay');
  }

  private wirePeer(pc: XferPeer): void {
    pc.onicecandidate = (e) => {
      if (this.ended) return;
      if (e.candidate) {
        this.iceBatch.push(e.candidate);
        if (this.iceBatch.length >= MAX_ICE) this.flushOut(false);
        else this.iceTimer ??= this.o.deps.setTimer(() => this.flushOut(false), 120);
      } else this.flushOut(true);
    };
    pc.onconnectionstatechange = () => {
      if (this.ended) return;
      if (pc.connectionState === 'failed') this.fail('connect');
      else if (pc.connectionState === 'disconnected' || pc.connectionState === 'closed') {
        // a short blip may heal; the stall watchdog decides
      }
    };
  }

  private flushOut(end: boolean): void {
    if (this.iceTimer) this.o.deps.clearTimer(this.iceTimer);
    this.iceTimer = null;
    while (this.iceBatch.length) this.signal({ t: 'ice', c: this.iceBatch.splice(0, MAX_ICE) });
    if (end) this.signal({ t: 'ice', c: [], end: true });
  }

  private async flushIce(): Promise<void> {
    const list = this.pendingIce.splice(0);
    for (const c of list) await this.pc?.addIceCandidate(c).catch(() => undefined);
  }

  private async openAsSender(): Promise<void> {
    const pc = (this.pc = this.o.deps.createPeer(await this.config()));
    this.wirePeer(pc);
    const dc = this.attach(pc.createDataChannel('file', { ordered: true }));
    void dc;
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    this.signal({ t: 'offer', sdp: pc.localDescription?.sdp ?? offer.sdp ?? '', v: 2 });
  }

  private async answer(sdp: string): Promise<void> {
    this.gotOffer = true;
    this.clearTimers();
    this.every(5000, () => this.watch());
    this.arm(CONNECT_MS, () => this.fail('connect'));
    this.set({ phase: 'connecting' });
    const pc = (this.pc = this.o.deps.createPeer(await this.config()));
    this.wirePeer(pc);
    pc.ondatachannel = (e) => this.attach(e.channel);
    await pc.setRemoteDescription({ type: 'offer', sdp });
    this.remoteSet = true;
    await this.flushIce();
    const ans = await pc.createAnswer();
    await pc.setLocalDescription(ans);
    this.signal({ t: 'answer', sdp: pc.localDescription?.sdp ?? ans.sdp ?? '', v: 2 });
  }

  private attach(dc: DataChannelLike): DataChannelLike {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = LOW_WATER;
    dc.onbufferedamountlow = () => this.wakeUp();
    dc.onopen = () => void this.onOpen();
    dc.onclose = () => {
      if (!this.ended) this.fail('peer_gone');
    };
    dc.onerror = () => {
      if (!this.ended) this.fail('peer_gone');
    };
    dc.onmessage = (e) => this.onData(e.data);
    if (dc.readyState === 'open') void this.onOpen();
    return dc;
  }

  private opened = false;
  private async onOpen(): Promise<void> {
    if (this.opened || this.ended) return;
    this.opened = true;
    this.clearTimers();
    this.every(5000, () => this.watch());
    this.lastProgress = this.o.deps.now();
    this.set({ phase: 'transferring' });
    void this.detectRoute();
    if (this.o.role === 'send') await this.sendLoop().catch(() => this.fail('peer_gone'));
  }

  private async detectRoute(): Promise<void> {
    try {
      const stats = await this.pc?.getStats();
      if (!stats) return;
      const cands = new Map<string, string>();
      let pair: Record<string, unknown> | null = null;
      stats.forEach((r) => {
        if (r.type === 'local-candidate' || r.type === 'remote-candidate') cands.set(String(r.id), String(r.candidateType));
        if (r.type === 'candidate-pair' && (r.nominated === true || r.selected === true) && r.state === 'succeeded') pair = r;
      });
      const p = pair as Record<string, unknown> | null;
      if (!p) return;
      const l = cands.get(String(p.localCandidateId));
      const r = cands.get(String(p.remoteCandidateId));
      this.set({ via: l === 'relay' || r === 'relay' ? 'relay' : 'direct' });
    } catch {
      /* stats are decoration */
    }
  }

  // ---- sender ---------------------------------------------------------------------------------------------------

  private wakeUp(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
  private async room(): Promise<void> {
    const dc = this.dc!;
    while (!this.ended && (dc.bufferedAmount > HIGH_WATER || this.sent - this.acked > WINDOW)) {
      await new Promise<void>((r) => (this.wake = r));
    }
  }

  private async sendLoop(): Promise<void> {
    const dc = this.dc!;
    const file = this.o.file!;
    dc.send(encodeCtl({ t: 'start', size: file.size }));
    for (let off = 0; off < file.size && !this.ended; off += READ_BLOCK) {
      const block = new Uint8Array(await file.slice(off, Math.min(file.size, off + READ_BLOCK)).arrayBuffer());
      for (let p = 0; p < block.length && !this.ended; p += CHUNK) {
        await this.room();
        if (this.ended) return;
        dc.send(block.subarray(p, Math.min(block.length, p + CHUNK)));
        this.sent += Math.min(CHUNK, block.length - p);
      }
    }
    if (this.ended) return;
    dc.send(encodeCtl({ t: 'end', size: file.size }));
    // the receiver says `fin` once everything is on its disk; until then the transfer is not done
    this.arm(FINISH_MS, () => !this.finSeen && this.fail('stalled'));
  }

  // ---- data channel input (both roles) --------------------------------------------------------------------------

  private onData(d: unknown): void {
    if (this.ended) return;
    if (typeof d === 'string') {
      const c = decodeCtl(d);
      if (!c) return this.fail('protocol');
      return this.onCtl(c);
    }
    if (this.o.role !== 'recv' || !this.sawStart || this.sawEnd) return this.fail('protocol');
    const u8 = d instanceof ArrayBuffer ? new Uint8Array(d) : ArrayBuffer.isView(d) ? new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength) : null;
    if (!u8) return this.fail('protocol');
    this.received += u8.length;
    if (this.received > this.o.size) return this.fail('size');
    // an honest sender never runs further ahead of the disk than WINDOW (+ one ack interval); a peer that does is trying to fill memory
    if (this.received - this.written > WINDOW + ACK_EVERY + 4 * CHUNK) return this.fail('protocol');
    this.lastProgress = this.o.deps.now();
    const sink = this.o.sink!;
    this.chain = this.chain.then(async () => {
      if (this.ended) return;
      try {
        await sink.write(u8);
      } catch {
        this.dcSend({ t: 'err', c: 'disk' });
        return this.fail('disk');
      }
      this.written += u8.length;
      this.progress(this.written);
      if (this.written - this.lastAck >= ACK_EVERY) this.ack();
    });
  }

  private ack(): void {
    this.lastAck = this.written;
    this.dcSend({ t: 'ack', n: this.written });
  }

  private onCtl(c: ReturnType<typeof decodeCtl> & object): void {
    const recv = this.o.role === 'recv';
    switch (c.t) {
      case 'cancel':
        return this.finish('canceled');
      case 'err':
        return this.fail(c.c === 'disk' ? 'disk' : 'size');
      case 'start':
        if (!recv || this.sawStart || c.size !== this.o.size) return this.fail(recv && c.size !== this.o.size ? 'size' : 'protocol');
        this.sawStart = true;
        return;
      case 'end':
        if (!recv || !this.sawStart) return this.fail('protocol');
        this.sawEnd = true;
        void this.chain.then(async () => {
          if (this.ended) return;
          if (this.received !== this.o.size || c.size !== this.o.size) {
            this.dcSend({ t: 'err', c: 'size' });
            return this.fail('size');
          }
          try {
            await this.o.sink!.close();
          } catch {
            this.dcSend({ t: 'err', c: 'disk' });
            return this.fail('disk');
          }
          this.dcSend({ t: 'fin' });
          this.progress(this.o.size);
          this.finish('done');
        });
        return;
      case 'ack':
        if (recv || c.n < this.acked || c.n > this.sent) return;
        this.acked = c.n;
        this.lastProgress = this.o.deps.now();
        this.progress(c.n);
        this.wakeUp();
        return;
      case 'fin':
        if (recv || !this.sawEndSent()) return;
        this.finSeen = true;
        this.progress(this.o.size);
        return this.finish('done');
    }
  }
  private sawEndSent(): boolean {
    return this.sent >= this.o.size;
  }

  private dcSend(c: Parameters<typeof encodeCtl>[0]): void {
    try {
      if (this.dc?.readyState === 'open') this.dc.send(encodeCtl(c));
    } catch {
      /* closing */
    }
  }

  // ---- state ----------------------------------------------------------------------------------------------------

  private progress(bytes: number): void {
    const now = this.o.deps.now();
    if (!this.speedAt) {
      this.speedAt = now;
      this.speedBytes = bytes;
    }
    let speed = this.v.speed;
    if (now - this.speedAt >= 1000) {
      const inst = ((bytes - this.speedBytes) * 1000) / (now - this.speedAt);
      speed = speed ? speed * 0.6 + inst * 0.4 : inst;
      this.speedAt = now;
      this.speedBytes = bytes;
    }
    this.set({ bytes, speed: Math.round(speed) });
  }

  private set(p: Partial<XferView>): void {
    this.v = { ...this.v, ...p };
    this.o.onChange(this.v);
  }

  private watch(): void {
    if (this.ended || this.v.phase !== 'transferring') return;
    if (this.o.deps.now() - this.lastProgress > STALL_MS) this.fail('stalled');
  }

  private fail(code: FailCode): void {
    if (this.ended) return;
    this.signal({ t: 'hangup' });
    this.finish('failed', code);
  }

  private finish(phase: 'done' | 'failed' | 'canceled' | 'declined', error?: FailCode): void {
    if (this.ended) return;
    this.ended = true;
    this.clearTimers();
    if (this.iceTimer) this.o.deps.clearTimer(this.iceTimer);
    this.wakeUp();
    const sink = this.o.sink;
    if (sink && phase !== 'done') void sink.abort().catch(() => undefined);
    // let the last frames (hangup) go out, then close the transport
    const pc = this.pc;
    const dc = this.dc;
    this.o.deps.setTimer(() => {
      try {
        dc?.close();
        pc?.close();
      } catch {
        /* already closed */
      }
    }, phase === 'done' ? 1500 : 300);
    this.v = { ...this.v, phase, error, speed: 0 };
    this.o.onChange(this.v);
    this.o.onEnd(this.v);
  }

  // ---- helpers --------------------------------------------------------------------------------------------------

  private signal(s: Signal): void {
    const id = this.o.callId;
    this.out = this.out
      .then(async () => {
        const blob = await this.o.channel.seal(enc(s));
        // a relay that is briefly offline: a few more tries, the phases above have their own timeouts
        for (let i = 0; i < 4 && !this.o.deps.sendRelay(id, blob); i++) await new Promise<void>((r) => this.o.deps.setTimer(r, 800));
      })
      .catch(() => undefined);
  }

  private arm(ms: number, fn: () => void): void {
    const h = this.o.deps.setTimer(() => {
      this.timers.delete(h);
      if (!this.ended) fn();
    }, ms);
    this.timers.add(h);
  }
  private every(ms: number, fn: () => void): void {
    const tick = () => {
      if (this.ended) return;
      fn();
      this.arm(ms, tick);
    };
    this.arm(ms, tick);
  }
  private clearTimers(): void {
    for (const h of this.timers) this.o.deps.clearTimer(h);
    this.timers.clear();
  }
}
