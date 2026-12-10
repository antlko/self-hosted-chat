import { CallChannel } from '../crypto/calls';
import { fromBase64Url } from '../crypto/bytes';
import type { CallSummary } from './callinfo';
import { CallLog } from './calllog';
import { decodeSignal, type Signal } from './signals';
import { type Identity, generateIdentity, sign } from '../crypto/identity';
import { CallManager, type CallMessage, type ManagerDeps } from './manager';
import type { PeerLike } from './rtc';
import type { EndReason, TurnCreds } from './types';

export class FakeTrack {
  enabled = true;
  stopped = false;
  readyState: 'live' | 'ended' = 'live';
  muted = false;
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

let ufragSeq = 0;
export class FakePeer implements PeerLike {
  iceConnectionState = 'new';
  /** Like the browser: 'connected' only when ICE and DTLS are both up (`setIce` moves it along unless told not to). */
  connectionState = 'new';
  iceGatheringState = 'new';
  /** Like a browser: setRemoteDescription(answer) throws unless a local offer is pending. */
  signalingState = 'stable';
  remoteDescription: { type: string; sdp: string } | null = null;
  localDescription: { type: string; sdp: string } | null = null;
  onicecandidate: PeerLike['onicecandidate'] = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onicegatheringstatechange: (() => void) | null = null;
  onicecandidateerror: PeerLike['onicecandidateerror'] = null;
  /** The ice-ufrag of the current local description (a new one per ICE generation, like a browser). */
  ufrag = '';
  private answeredFor: string | null = null;
  /** What `getStats()` reports (tests set it). */
  stats: Record<string, unknown>[] = [];
  /** Every SRD in order (type + ufrag), to see duplicates reach the peer connection. */
  srd: { type: string; ufrag: string | null }[] = [];
  localCandidates: string[] = [];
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
  /** video sections this connection knows about (addTrack of a video track or addTransceiver) */
  transceivers: { kind: string; direction: string }[] = [];
  addTransceiver(kind: 'video', init?: { direction?: string }) {
    this.transceivers.push({ kind, direction: init?.direction ?? 'sendrecv' });
    return {};
  }
  getTransceivers() {
    return this.transceivers.map((t) => ({ receiver: { track: { kind: t.kind } } }));
  }
  addTrack(track: MediaStreamTrack) {
    if ((track as unknown as { kind: string }).kind === 'video') this.transceivers.push({ kind: 'video', direction: 'sendrecv' });
    const s = {
      track,
      replaceTrack: async (t: MediaStreamTrack | null) => {
        s.track = t as MediaStreamTrack;
      },
    };
    this.senders.push(s);
    return s;
  }
  private sdp(): string {
    return `v=0\r\na=ice-ufrag:${this.ufrag}\r\na=fingerprint:sha-256 ${this.fingerprint}\r\n${this.localCandidates.map((c) => `a=${c}\r\n`).join('')}`;
  }
  async createOffer(o?: { iceRestart?: boolean }) {
    this.offers.push(o ?? {});
    if (o?.iceRestart || !this.ufrag) {
      this.ufrag = `u${++ufragSeq}`;
      this.localCandidates = [];
    }
    return { type: 'offer', sdp: this.sdp() };
  }
  async createAnswer() {
    const remote = /a=ice-ufrag:(\S+)/.exec(this.remoteDescription?.sdp ?? '')?.[1] ?? null;
    if (!this.ufrag || this.answeredFor !== remote) {
      this.ufrag = `u${++ufragSeq}`;
      this.localCandidates = [];
      this.answeredFor = remote;
    }
    return { type: 'answer', sdp: this.sdp() };
  }
  async setLocalDescription(d: { type: string; sdp?: string }) {
    this.localDescription = { type: d.type, sdp: d.sdp ?? '' };
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    if (d.type === 'answer' && this.signalingState !== 'have-local-offer') throw Object.assign(new Error('wrong state'), { name: 'InvalidStateError' });
    this.srd.push({ type: d.type, ufrag: /a=ice-ufrag:(\S+)/.exec(d.sdp)?.[1] ?? null });
    if (d.type === 'offer') this.signalingState = 'have-remote-offer';
    else this.signalingState = 'stable';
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
    return { forEach: (cb: (v: Record<string, unknown>) => void) => this.stats.forEach(cb) };
  }
  close() {
    this.closed = true;
  }
  // test controls
  /** ICE state change. `dtls: false` leaves connectionState alone (ICE connected, DTLS not done). */
  setIce(st: string, dtls = true) {
    this.iceConnectionState = st;
    if (dtls) this.connectionState = st === 'completed' ? 'connected' : st;
    this.oniceconnectionstatechange?.();
    if (dtls) this.onconnectionstatechange?.();
  }
  setConn(st: string) {
    this.connectionState = st;
    this.onconnectionstatechange?.();
  }
  emitCandidate(c = 'candidate:1 1 udp 1 1.2.3.4 5 typ relay') {
    this.localCandidates.push(c);
    this.onicecandidate?.({ candidate: { candidate: c, sdpMid: '0', sdpMLineIndex: 0 } });
  }
  /** End of gathering (the null candidate). */
  endGathering() {
    this.iceGatheringState = 'complete';
    this.onicegatheringstatechange?.();
    this.onicecandidate?.({ candidate: null });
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
  /** Call details summaries handed to `saveInfo` (ADR-009). */
  infos: { chatId: string; callId: string; summary: CallSummary }[];
  records: { callId: string; reason: EndReason; outgoing: boolean; durationMs: number }[];
  sentMessages: { chatId: string; body: { callId: string; callKey: string; video: boolean; hb?: boolean } }[];
  /** Local clock minus server clock is -serverOffset: `serverNow()` = local + serverOffset. */
  serverOffset: number;
  /** Call ids the history already has an outcome for. */
  knownIds: Set<string>;
  mediaError: unknown;
  /** every getUserMedia request made by this side */
  mediaAsks: { video: boolean; audio: boolean }[];
  /** When set, getUserMedia waits for it (the permission prompt is still open). */
  mediaGate: Promise<void> | null;
  turnFetches: number;
  fingerprint: string;
  creds: TurnCreds;
  log: CallLog;
  /** The Settings switch "Direct connection fallback" of this side (default on, like the product). */
  fallbackOn: boolean;
  /** Times the manager handed a sealed frame to `sendRelay` (sealing is async: a condition tests can wait on). */
  relayCalls: number;
}

export class Net {
  /** frames in flight: from -> to */
  queue: { from: Side; to: Side; callId: string; blob: Uint8Array }[] = [];
  dropRelay = false;
  /** Offline: `sendRelay` returns false and nothing is delivered. */
  offline = false;
  tap: ((f: { from: Side; to: Side; callId: string; blob: Uint8Array }) => Uint8Array | null | Promise<Uint8Array | null>) | null = null;
  /** callKey (base64url) per call id, from the stored call message: lets tests read the type of a sealed frame. */
  keys = new Map<string, string>();
  private spies = new Map<string, CallChannel>();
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
      infos: [],
      sentMessages: [],
      mediaError: null,
      mediaAsks: [],
      mediaGate: null,
      serverOffset: 0,
      knownIds: new Set(),
      turnFetches: 0,
      fingerprint: id === 'A' ? 'AA:11' : 'BB:22',
      creds: { username: '1:a', password: 'p', ttl: 3600, urls: ['turn:t:3478'] },
      log: new CallLog(this.clock.now),
      fallbackOn: true,
      relayCalls: 0,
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
        this.keys.set(body.callId, body.callKey);
      },
      sendRelay: (toUser, callId, blob) => {
        const to = this.sides.find((s) => s.id === toUser)!;
        side.relayCalls++;
        if (this.offline) return false;
        if (to && !this.dropRelay) this.queue.push({ from: side, to, callId, blob });
        return true;
      },
      makeChannel: ({ callId, callKey, role }) =>
        new CallChannel({ callId, callKey, role, sign: (d) => sign(ident.privateKey, d), peerIdentityPub: peerIdentity().publicRaw, selfDeviceId: `dev-${id}`, peerDeviceId: `dev-${id === 'A' ? 'B' : 'A'}` }),
      getMedia: async (video, _facing, audio) => {
        if (side.mediaGate) await side.mediaGate;
        if (side.mediaError) throw side.mediaError;
        side.mediaAsks.push({ video, audio: audio !== false });
        const m = new FakeStream([...(audio !== false ? [new FakeTrack('audio')] : []), ...(video ? [new FakeTrack('video')] : [])]);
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
        nextRefreshIn: () => side.creds.ttl * 500,
      },
      log: side.log,
      iceMode: () => 'relay',
      fallback: () => side.fallbackOn,
      record: (callId, o) => side.records.push({ callId, ...o }),
      saveInfo: (chatId, callId, summary) => side.infos.push({ chatId, callId, summary }),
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
      const blob = this.tap ? await this.tap(f) : f.blob;
      if (blob) f.to.mgr.onRelay({ fromUser: f.from.id, callId: f.callId, blob });
      await new Promise((r) => setTimeout(r, 2));
    }
  }

  /** The decoded signal inside a sealed frame (read with a spy channel that has its own receive counter: the real peer is untouched). */
  async signalOf(f: { from: Side; to: Side; callId: string; blob: Uint8Array }): Promise<Signal | null> {
    const key = this.keys.get(f.callId);
    if (!key) return null;
    const callerSide = this.sides.find((s) => s.sentMessages.some((m) => m.body.callId === f.callId)) ?? f.from;
    const toIsCaller = f.to === callerSide;
    const id = `${f.callId}|${f.from.id}`;
    let ch = this.spies.get(id);
    if (!ch) {
      ch = new CallChannel({
        callId: f.callId,
        callKey: fromBase64Url(key),
        role: toIsCaller ? 'caller' : 'callee',
        sign: async () => new Uint8Array(64),
        peerIdentityPub: f.from.ident.publicRaw,
        selfDeviceId: `dev-${f.to.id}`,
        peerDeviceId: `dev-${f.from.id}`,
      });
      this.spies.set(id, ch);
    }
    try {
      return decodeSignal(await ch.open(f.blob));
    } catch {
      return null;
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
