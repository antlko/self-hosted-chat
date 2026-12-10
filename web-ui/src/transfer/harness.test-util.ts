import { CallChannel } from '../crypto/calls';
import { type Identity, generateIdentity, sign } from '../crypto/identity';
import type { SaveSink } from '../media/filesink';
import type { XferBody } from '../engine/body';
import { TransferManager, type ManagerDeps } from './manager';
import type { DataChannelLike, XferPeer } from './types';

let seq = 0;

/** An in-memory data channel pair: sends are delivered a tick later, `bufferedAmount` drains like a real one. */
export class FakeDC implements DataChannelLike {
  readyState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = 'blob';
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  other: FakeDC | null = null;
  sentBytes = 0;
  /** max bufferedAmount ever seen (back-pressure checks) */
  peak = 0;
  /** when set, delivery is held until released (slow receiver) */
  hold = false;
  private held: (() => void)[] = [];
  send(d: string | ArrayBufferView | ArrayBuffer): void {
    if (this.readyState !== 'open') throw new Error('not open');
    const size = typeof d === 'string' ? d.length : d instanceof ArrayBuffer ? d.byteLength : d.byteLength;
    const copy = typeof d === 'string' ? d : d instanceof ArrayBuffer ? d.slice(0) : (d.buffer as ArrayBuffer).slice(d.byteOffset, d.byteOffset + d.byteLength);
    this.bufferedAmount += size;
    this.sentBytes += size;
    this.peak = Math.max(this.peak, this.bufferedAmount);
    const deliver = () => {
      setTimeout(() => {
        const was = this.bufferedAmount;
        this.bufferedAmount -= size;
        if (was > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.();
        if (this.other?.readyState === 'open') this.other.onmessage?.({ data: copy });
      }, 0);
    };
    if (this.hold) this.held.push(deliver);
    else deliver();
  }
  release(): void {
    this.hold = false;
    for (const f of this.held.splice(0)) f();
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
    const o = this.other;
    if (o && o.readyState !== 'closed') setTimeout(() => ((o.readyState = 'closed'), o.onclose?.()), 0);
  }
}

const peers = new Map<string, FakePeer>();

/** Just enough of RTCPeerConnection: offer/answer text carries an id, the link opens when both descriptions are set. */
export class FakePeer implements XferPeer {
  iceConnectionState = 'new';
  connectionState = 'new';
  iceGatheringState = 'new';
  signalingState = 'stable';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  onicecandidate: XferPeer['onicecandidate'] = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  onicecandidateerror: XferPeer['onicecandidateerror'] = null;
  ontrack: XferPeer['ontrack'] = null;
  ondatachannel: XferPeer['ondatachannel'] = null;
  id = `p${++seq}`;
  dc: FakeDC | null = null;
  closed = false;
  added: unknown[] = [];
  route: 'host' | 'relay' = 'host';
  /** when true the link never comes up */
  static blackhole = false;
  constructor(public cfg: RTCConfiguration) {
    peers.set(this.id, this);
  }
  addTrack(): never {
    throw new Error('no tracks');
  }
  createDataChannel(): DataChannelLike {
    this.dc = new FakeDC();
    return this.dc;
  }
  async createOffer() {
    return { type: 'offer', sdp: `v=0\r\na=x-peer:${this.id}\r\n` };
  }
  async createAnswer() {
    return { type: 'answer', sdp: `v=0\r\na=x-peer:${this.id}\r\n` };
  }
  async setLocalDescription(d: { type: string; sdp?: string }) {
    this.localDescription = { type: d.type, sdp: d.sdp ?? '' };
    setTimeout(() => this.onicecandidate?.({ candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } }), 0);
    setTimeout(() => this.onicecandidate?.({ candidate: null }), 1);
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
    const other = peers.get(/x-peer:(\S+)/.exec(d.sdp)![1]!)!;
    if (d.type === 'answer' && !FakePeer.blackhole) {
      // we are the offerer; the answerer already holds our offer: bring the channel up
      const mine = this.dc!;
      const theirs = new FakeDC();
      mine.other = theirs;
      theirs.other = mine;
      setTimeout(() => {
        other.ondatachannel?.({ channel: theirs });
        mine.readyState = 'open';
        theirs.readyState = 'open';
        this.connectionState = other.connectionState = 'connected';
        this.onconnectionstatechange?.();
        other.onconnectionstatechange?.();
        mine.onopen?.();
        theirs.onopen?.();
      }, 0);
    }
  }
  async addIceCandidate(c: unknown) {
    this.added.push(c);
  }
  setConfiguration() {}
  getSenders() {
    return [];
  }
  async getStats() {
    const r = this.route;
    const all: Record<string, unknown>[] = [
      { type: 'local-candidate', id: 'l', candidateType: r },
      { type: 'remote-candidate', id: 'r', candidateType: 'host' },
      { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'l', remoteCandidateId: 'r' },
    ];
    return { forEach: (cb: (v: Record<string, unknown>) => void) => all.forEach(cb) };
  }
  close() {
    this.closed = true;
  }
}

export class MemSink implements SaveSink {
  kind = 'blob' as const;
  chunks: Uint8Array[] = [];
  closed = false;
  aborted = false;
  failWrites = false;
  delayMs = 0;
  bytes = 0;
  async write(c: Uint8Array) {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWrites) throw new Error('disk full');
    this.chunks.push(c.slice());
    this.bytes += c.length;
  }
  async close() {
    this.closed = true;
  }
  async abort() {
    this.aborted = true;
  }
  total(): Uint8Array {
    const out = new Uint8Array(this.bytes);
    let o = 0;
    for (const c of this.chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  }
}

export interface Side {
  id: string;
  mgr: TransferManager;
  offered: { chatId: string; body: XferBody }[];
  frames: number;
  peers: FakePeer[];
}

export class Wire {
  sides: Record<string, Side> = {};
  /** frames dropped while true */
  drop = false;
  /** every frame handed to the relay, in order */
  log: { from: string; callId: string; blob: Uint8Array }[] = [];
  idents: Record<string, Identity> = {};
  keyOf = new Map<string, Uint8Array>();
  now = 1_000_000;
  /** the frames' target is delivered on the next macrotask, in order */
  private q: Promise<void> = Promise.resolve();

  async init(): Promise<{ A: Side; B: Side }> {
    this.idents.A = await generateIdentity();
    this.idents.B = await generateIdentity();
    return { A: this.mk('A', 'B'), B: this.mk('B', 'A') };
  }

  private mk(id: string, other: string): Side {
    const side: Side = { id, offered: [], frames: 0, peers: [], mgr: null as unknown as TransferManager };
    const ident = this.idents[id]!;
    const deps: ManagerDeps = {
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      turn: async () => ({ username: 'u', password: 'p', ttl: 3600, urls: ['turn:t:3478'] }),
      stun: () => [],
      relayOnly: () => false,
      createPeer: (cfg) => {
        const p = new FakePeer(cfg);
        side.peers.push(p);
        return p;
      },
      sendRelay: (_to, callId, blob) => {
        side.frames++;
        this.log.push({ from: id, callId, blob });
        if (this.drop) return true;
        this.q = this.q.then(
          () =>
            new Promise<void>((r) =>
              setTimeout(() => {
                void this.sides[other]!.mgr.onRelay({ fromUser: id, callId, blob }).finally(r);
              }, 0),
            ),
        );
        return true;
      },
      newIds: () => {
        const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
        const xferId = `xfer${Math.random().toString(36).slice(2, 12)}abc`;
        this.keyOf.set(xferId, key);
        return { xferId, key };
      },
      toB64: (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
      fromB64: (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
      newAttempt: () => Math.random().toString(36).slice(2, 10).padEnd(8, 'x'),
      makeChannel: ({ callId, key, role }) =>
        new CallChannel({ callId, callKey: key, role, sign: (d) => sign(ident.privateKey, d), peerIdentityPub: this.idents[other]!.publicRaw, selfDeviceId: `dev-${id}`, peerDeviceId: `dev-${other}` }),
      sendOffer: async (chatId, body) => {
        side.offered.push({ chatId, body });
        return 'm1';
      },
    };
    side.mgr = new TransferManager(deps);
    this.sides[id] = side;
    return side;
  }
}

export const bytesOf = (n: number): Uint8Array<ArrayBuffer> => {
  const u = new Uint8Array(new ArrayBuffer(n));
  for (let i = 0; i < n; i++) u[i] = (i * 31 + 7) & 255;
  return u;
};
