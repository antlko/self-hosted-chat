import { CallChannel } from '../crypto/calls';
import { type Identity, generateIdentity, sign } from '../crypto/identity';
import { CallManager, type CallMessage, type ManagerDeps } from './manager';
import type { PeerLike } from './rtc';
import type { EndReason, TurnCreds } from './types';

export class FakeTrack {
  enabled = true;
  stopped = false;
  constructor(public kind: 'audio' | 'video') {}
  stop(): void {
    this.stopped = true;
  }
}
export class FakeStream {
  constructor(public tracks: FakeTrack[] = []) {}
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  addTrack = (t: FakeTrack) => void this.tracks.push(t);
  removeTrack = (t: FakeTrack) => void (this.tracks = this.tracks.filter((x) => x !== t));
}

export class FakePeer implements PeerLike {
  iceConnectionState = 'new';
  remoteDescription: { type: string; sdp: string } | null = null;
  onicecandidate: PeerLike['onicecandidate'] = null;
  oniceconnectionstatechange: (() => void) | null = null;
  ontrack: PeerLike['ontrack'] = null;
  closed = false;
  offers: { iceRestart?: boolean }[] = [];
  configs: RTCConfiguration[] = [];
  added: unknown[] = [];
  senders: { track: MediaStreamTrack | null; replaceTrack: (t: MediaStreamTrack | null) => Promise<void> }[] = [];
  constructor(
    public cfg: RTCConfiguration,
    public fingerprint = 'AA:BB',
  ) {}
  addTrack(track: MediaStreamTrack) {
    const s = {
      track,
      replaceTrack: async (t: MediaStreamTrack | null) => {
        s.track = t as MediaStreamTrack;
      },
    };
    this.senders.push(s);
    return s;
  }
  async createOffer(o?: { iceRestart?: boolean }) {
    this.offers.push(o ?? {});
    return { type: 'offer', sdp: `v=0\r\na=fingerprint:sha-256 ${this.fingerprint}\r\n` };
  }
  async createAnswer() {
    return { type: 'answer', sdp: `v=0\r\na=fingerprint:sha-256 ${this.fingerprint}\r\n` };
  }
  async setLocalDescription() {}
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remoteDescription = d;
  }
  async addIceCandidate(c: unknown) {
    this.added.push(c);
  }
  setConfiguration(c: RTCConfiguration) {
    this.configs.push(c);
  }
  getSenders() {
    return this.senders;
  }
  async getStats() {
    return { forEach: () => undefined };
  }
  close() {
    this.closed = true;
  }
  // test controls
  setIce(st: string) {
    this.iceConnectionState = st;
    this.oniceconnectionstatechange?.();
  }
  emitCandidate(c = 'candidate:1 1 udp 1 1.2.3.4 5 typ relay') {
    this.onicecandidate?.({ candidate: { candidate: c, sdpMid: '0', sdpMLineIndex: 0 } });
  }
}

export class Clock {
  t = 1_000_000;
  private next = 1;
  private timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimer = (h: unknown): void => void this.timers.delete(h as number);
  /** Advances time, firing due timers in order (async work between them is the caller's business). */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = Math.max(this.t, due[1].at);
      due[1].fn();
    }
    this.t = end;
  }
}

export interface Side {
  id: string;
  ident: Identity;
  mgr: CallManager;
  clock: Clock;
  peers: FakePeer[];
  media: FakeStream[];
  records: { callId: string; reason: EndReason; outgoing: boolean; durationMs: number }[];
  sentMessages: { chatId: string; body: { callId: string; callKey: string; video: boolean; hb?: boolean } }[];
  /** Local clock minus server clock is -serverOffset: `serverNow()` = local + serverOffset. */
  serverOffset: number;
  /** Call ids the history already has an outcome for. */
  knownIds: Set<string>;
  mediaError: unknown;
  turnFetches: number;
  fingerprint: string;
  creds: TurnCreds;
}

export class Net {
  /** frames in flight: from -> to */
  queue: { from: Side; to: Side; callId: string; blob: Uint8Array }[] = [];
  dropRelay = false;
  /** Offline: `sendRelay` returns false and nothing is delivered. */
  offline = false;
  tap: ((f: { from: Side; to: Side; callId: string; blob: Uint8Array }) => Uint8Array | null) | null = null;
  constructor(public clock = new Clock()) {}

  async side(id: string, peerIdentity: () => Identity): Promise<Side> {
    const ident = await generateIdentity();
    const side: Side = {
      id,
      ident,
      clock: this.clock,
      peers: [],
      media: [],
      records: [],
      sentMessages: [],
      mediaError: null,
      serverOffset: 0,
      knownIds: new Set(),
      turnFetches: 0,
      fingerprint: id === 'A' ? 'AA:11' : 'BB:22',
      creds: { username: '1:a', password: 'p', ttl: 3600, urls: ['turn:t:3478'] },
      mgr: null as unknown as CallManager,
    };
    const deps: ManagerDeps = {
      now: this.clock.now,
      serverNow: () => this.clock.now() + side.serverOffset,
      known: (id) => side.knownIds.has(id),
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
      sendCallMessage: async (chatId, body) => {
        side.sentMessages.push({ chatId, body });
      },
      sendRelay: (toUser, callId, blob) => {
        const to = this.sides.find((s) => s.id === toUser)!;
        if (this.offline) return false;
        if (to && !this.dropRelay) this.queue.push({ from: side, to, callId, blob });
        return true;
      },
      makeChannel: ({ callId, callKey, role }) =>
        new CallChannel({ callId, callKey, role, sign: (d) => sign(ident.privateKey, d), peerIdentityPub: peerIdentity().publicRaw, selfDeviceId: `dev-${id}`, peerDeviceId: `dev-${id === 'A' ? 'B' : 'A'}` }),
      getMedia: async (video) => {
        if (side.mediaError) throw side.mediaError;
        const m = new FakeStream([new FakeTrack('audio'), ...(video ? [new FakeTrack('video')] : [])]);
        side.media.push(m);
        return m as unknown as MediaStream;
      },
      createPeer: (cfg) => {
        const p = new FakePeer(cfg, side.fingerprint);
        side.peers.push(p);
        return p;
      },
      turn: {
        get: async () => {
          side.turnFetches++;
          return side.creds;
        },
        nextRefreshIn: () => side.creds.ttl * 750,
      },
      iceMode: () => 'relay',
      record: (callId, o) => side.records.push({ callId, ...o }),
    };
    side.mgr = new CallManager(deps);
    this.sides.push(side);
    return side;
  }
  sides: Side[] = [];

  /** Delivers queued relay frames (and anything they trigger) until the network is quiet. */
  async pump(): Promise<void> {
    for (let quiet = 0; quiet < 6; ) {
      const f = this.queue.shift();
      if (!f) {
        await new Promise((r) => setTimeout(r, 4));
        quiet++;
        continue;
      }
      quiet = 0;
      const blob = this.tap ? this.tap(f) : f.blob;
      if (blob) f.to.mgr.onRelay({ fromUser: f.from.id, callId: f.callId, blob });
      await new Promise((r) => setTimeout(r, 2));
    }
  }

  /** Delivers the stored call message the caller produced to the callee (the chat path). */
  deliverCallMessage(from: Side, to: Side, opts: Partial<CallMessage> = {}): void {
    const m = from.sentMessages[from.sentMessages.length - 1]!;
    to.mgr.onCallMessage({ chatId: m.chatId, fromUserId: from.id, callId: m.body.callId, callKey: m.body.callKey, video: m.body.video, hb: m.body.hb, ts: this.clock.now(), outgoing: false, direct: true, ...opts });
  }
}

export async function pairOfSides(): Promise<{ net: Net; A: Side; B: Side }> {
  const net = new Net();
  const o: { a?: Side; b?: Side } = {};
  o.a = await net.side('A', () => o.b!.ident);
  o.b = await net.side('B', () => o.a!.ident);
  return { net, A: o.a, B: o.b };
}

/** Full happy path up to both sides active. */
export async function connect(net: Net, A: Side, B: Side, video = false): Promise<void> {
  await A.mgr.startCall('chat', 'B', video);
  net.deliverCallMessage(A, B);
  await B.mgr.accept();
  await net.pump();
  A.peers[0]!.emitCandidate();
  B.peers[0]!.emitCandidate();
  A.clock.advance(100);
  await net.pump();
  A.peers[0]!.setIce('connected');
  B.peers[0]!.setIce('connected');
}
