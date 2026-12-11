/**
 * Call state machine (1:1). Pure logic: every side effect goes through `ManagerDeps` (engine, WebRTC, media, timers), so it runs
 * against a fake peer connection in tests.
 *
 *   caller: startCall -> call message (rings) -> [accept] -> offer -> [answer] -> ICE -> active
 *   callee: call message -> incoming -> accept() -> [offer] -> answer -> ICE -> active
 *
 * Only the caller creates offers (also ICE restarts; the callee asks with `restart`), so there is no offer glare inside a call.
 * Call glare (both sides ring each other): the call with the smaller callId wins; the other side drops its own call and answers.
 */
import { CallChannel, newCallIds } from '../crypto/calls';
import { fromBase64Url, toBase64Url } from '../crypto/bytes';
import { type CallLog, type CallRec, summarizeStats } from './calllog';
import { type CallSummary, StatsAgg, buildSummary } from './callinfo';
import { type IceCand, MAX_ICE, MAX_SDP, type Signal, decodeSignal, encodeSignal, sdpFingerprints, sdpUfrag } from './signals';
import { type GetMedia, type IceMode, type PeerLike, capVideo, isPermissionError, rtcConfig, rtcFallbackConfig, stopStream } from './rtc';
import { cleanStun } from './turn';
import {
  ANSWER_RESEND_MS,
  CONNECT_TIMEOUT_MS,
  type CallState,
  DTLS_STALL_MS,
  type EndReason,
  FALLBACK_CALLEE_MIN_MS,
  FALLBACK_DIRECT_MS,
  FALLBACK_MAX_REPLIES,
  FALLBACK_RESEND_MS,
  FALLBACK_WAIT_MS,
  FIRST_CONNECT_RESTART_MS,
  FRESH_MS,
  IDLE,
  OFFER_RESEND_GAP_MS,
  RECONNECT_BUDGET_MS,
  RING_TIMEOUT_MS,
  SLOW_HINT_MS,
  type TurnCreds,
} from './types';

export interface CallMessage {
  chatId: string;
  fromUserId: string;
  callId: string;
  callKey: string;
  video: boolean;
  /** Server timestamp of the stored message (ms). */
  ts: number;
  /** Sent by this account (own echo): never rings. */
  outgoing: boolean;
  /** The chat is a direct chat. Calls are 1:1: anything else is dropped. */
  direct: boolean;
  /** The invite carried `hb:1`: the caller sends a `ring` frame every 5 s while it rings (liveness). Absent on old clients. */
  hb?: boolean;
}

export interface ManagerDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  sendCallMessage(chatId: string, body: { callId: string; callKey: string; video: boolean; hb?: boolean }): Promise<unknown>;
  /** False when the frame could not be sent (offline): the manager keeps important frames and resends them in `flushPending()`. */
  sendRelay(toUser: string, callId: string, blob: Uint8Array): boolean;
  /** Server-corrected clock (ms) for the freshness of stored call messages (their `ts` is server time). Defaults to `now`. */
  serverNow?(): number;
  /** True when this call id already has an outcome in the history (it rang or was handled before): never ring it again. */
  known?(callId: string): boolean;
  /** null when the peer's identity key is unknown or blocked (key change). */
  makeChannel(a: { callId: string; callKey: Uint8Array; role: 'caller' | 'callee'; peerUserId: string }): CallChannel | null;
  getMedia: GetMedia;
  createPeer(cfg: RTCConfiguration): PeerLike;
  turn: { get(force?: boolean): Promise<TurnCreds>; nextRefreshIn(): number };
  iceMode(): IceMode;
  /** The Settings switch "Direct connection fallback" (default on). Absent = off. Read when the fallback is decided, not before. */
  fallback?(): boolean;
  /** History hook: the outcome of a call (shown in the chat bubble). */
  record(callId: string, o: { reason: EndReason; outgoing: boolean; durationMs: number }): void;
  /** Local diagnostics recorder (in-memory, never sent). Optional: absent in tests that do not look at it. */
  log?: CallLog;
  /** Call details (ADR-009): receives the final summary of a call that connected (or failed after being accepted). Local only. */
  saveInfo?(chatId: string, callId: string, summary: CallSummary): void;
}

interface Sess {
  callId: string;
  chatId: string;
  peer: string;
  video: boolean;
  outgoing: boolean;
  /** Callee: the invite promised caller heartbeats. */
  hb: boolean;
  /** Callee: local time the ring started (for the "cancelled within 10 s does not count" rule). */
  ringAt: number;
  /** Callee: the caller's `offer` arrived (stops the `accept` re-send). */
  gotOffer: boolean;
  /** The peer connection is being (or has been) built; shared by the pre-warm and the accept path. */
  peerP: Promise<void> | null;
  /** Local tracks were added to the peer connection (callee: after the microphone opened). */
  tracksAdded: boolean;
  /** Callee: newest offer that arrived before the peer connection and tracks were ready. */
  stash: string | null;
  /** `a=ice-ufrag` of the remote description currently applied: a repeat of it is a duplicate, not a restart. */
  remoteUfrag: string | null;
  /** Caller: the first offer is set as the local description (its `localDescription` is what gets resent). */
  offerSent: boolean;
  lastOfferResend: number;
  /** Local candidates of the current ICE generation (resent on `ice end`). */
  localCands: IceCand[];
  /** The one ICE restart for a DTLS stall was used. */
  dtlsRestarted: boolean;
  dtlsStuck: boolean;
  /** Direct-connection fallback (ADR-008): null = not used yet; one use per call. */
  fb: null | 'asked' | 'agreed' | 'done';
  /** Callee: our answer to the (first) `direct` and how many `direct` frames were answered. */
  fbReply: 'directok' | 'directno' | null;
  fbReplies: number;
  /** Callee: when the first offer was applied (the fallback is refused earlier than FALLBACK_CALLEE_MIN_MS after it). */
  remoteAt: number;
  /** The agreed fallback restart was requested while another negotiation was running: run it right after. */
  fbPending: boolean;
  /** The camera was switched on mid-call while another negotiation was running: offer again right after it. */
  upgradePending: boolean;
  /** Callee: we asked the caller to renegotiate with video and wait for its offer (rolled back when none comes). */
  vidReq: boolean;
  /** Caller: when the last `video` request was acted on (a resent frame inside a few seconds is a duplicate). */
  lastVideoReq: number;
  /** The configuration was widened to `all` + STUN by the fallback (credential refreshes must keep it). */
  widened: boolean;
  /** The first configuration was relay-only (not STUN-only, not the saved Direct setting): only then can the fallback widen it. */
  relayOnly: boolean;
  /** Validated `stun` entries of the credentials; used ONLY after both sides agreed. */
  stun: string[];
  creds: TurnCreds | null;
  /** Last TURN credentials applied to the peer connection (username), and when the refresh is due (wall clock). */
  credUser: string | null;
  refreshDueAt: number;
  rec: CallRec | undefined;
  mediaTries: number;
  /** Call details: running statistics, ICE restarts, local start time. */
  agg: StatsAgg;
  restarts: number;
  t0: number;
  /** Diagnostics end reason hints. */
  timedOut: boolean;
  iceFailed: boolean;
  channel: CallChannel | null;
  pc: PeerLike | null;
  local: MediaStream | null;
  remote: MediaStream | null;
  accepted: boolean;
  pinned: string | null;
  remoteSet: boolean;
  pendingIce: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }[];
  iceBatch: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }[];
  timers: Record<
    'ring' | 'connect' | 'iceFlush' | 'grace' | 'budget' | 'attempt' | 'refresh' | 'hb' | 'alive' | 'accept' | 'answerWd' | 'restart1' | 'restart2' | 'dtls' | 'slow' | 'stats' | 'agg' | 'fb' | 'fbRs' | 'fbWait' | 'vidWait' | 'camNote',
    unknown
  >;
  negotiating: boolean;
  /** STUN-only mode (from the credentials the peer connection was built with). */
  direct: boolean;
  /** ICE never connected while in STUN-only mode (drives the end-screen message only). */
  directFailed: boolean;
  done: boolean;
}

/** The callee waits this long for the caller's offer after asking for video; then the camera is switched off again. */
const VIDEO_REQ_MS = 10_000;
const MAX_EARLY_CALLS = 4;
const MAX_EARLY_PER_PEER = 2;
/** Ring spam: at most this many incoming call messages per peer per minute are looked at; the rest are ignored silently. */
const MAX_RINGS_PER_MIN = 3;
const MAX_EARLY_FRAMES = 24;
/** Caller liveness: the caller re-sends `ring` this often while it rings; a callee whose invite carries `hb` gives up after ALIVE_MS of silence. */
const HEARTBEAT_MS = 5000;
const ALIVE_MS = 15_000;
/** The callee repeats `accept` until the caller's `offer` arrives. */
const ACCEPT_RESEND_MS = 4000;
/** A call cancelled this quickly after it started ringing does not count against the ring-spam limit. */
const QUICK_CANCEL_MS = 10_000;
/** End frames (hangup/cancel/decline) that could not be sent are still resent up to this long after the call ended. */
const PENDING_END_MS = 45_000;
/** Frames kept per call while the relay is unreachable (ICE candidates included). */
const MAX_PENDING = 24;
/** Received candidates buffered until the remote description is set. */
const MAX_REMOTE_ICE = 128;
const MAX_LOCAL_CANDS = 64;
const END_FRAMES: ReadonlySet<string> = new Set(['hangup', 'decline', 'busy']);
const NOT_KEPT: ReadonlySet<string> = new Set(['ring', 'ringing', 'direct']);

export class CallManager {
  state: CallState = IDLE;
  private sess: Sess | null = null;
  private listeners = new Set<(s: CallState) => void>();
  private queue: Promise<void> = Promise.resolve();
  private early = new Map<string, { at: number; from: string; frames: Uint8Array[] }>();
  private seen: string[] = [];
  private rings = new Map<string, number[]>();
  /** Call ids that ended on this side (ms): their late relay frames are dropped, not buffered as "early". */
  private ended = new Map<string, number>();
  /** Sealed frames that could not be sent (offline), per call, resent by `flushPending()`. */
  private pending = new Map<string, { to: string; items: { t: string; blob: Uint8Array }[] }>();

  constructor(private readonly d: ManagerDeps) {}

  subscribe(fn: (s: CallState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** True while a call is ringing, connecting or running. */
  get busy(): boolean {
    return !!this.sess && !this.sess.done;
  }

  private set(p: Partial<CallState>): void {
    this.state = { ...this.state, ...p };
    for (const l of [...this.listeners]) l(this.state);
  }

  private timer(s: Sess, k: keyof Sess['timers'], ms: number, fn: () => void): void {
    this.d.clearTimer(s.timers[k]);
    s.timers[k] = this.d.setTimer(() => {
      s.timers[k] = null;
      if (!s.done) fn();
    }, ms);
  }
  private clearTimers(s: Sess): void {
    for (const k of Object.keys(s.timers) as (keyof Sess['timers'])[]) {
      this.d.clearTimer(s.timers[k]);
      s.timers[k] = null;
    }
  }

  private mk(p: { callId: string; chatId: string; peer: string; video: boolean; outgoing: boolean; hb?: boolean; ringAt?: number }): Sess {
    return {
      ...p,
      hb: !!p.hb,
      // the SAME timestamp that was pushed into `rings`, so `uncount` finds its entry with a real clock too (two now() calls can differ by a millisecond)
      ringAt: p.ringAt ?? this.d.now(),
      gotOffer: false,
      peerP: null,
      tracksAdded: false,
      stash: null,
      remoteUfrag: null,
      offerSent: false,
      lastOfferResend: -Infinity,
      localCands: [],
      dtlsRestarted: false,
      dtlsStuck: false,
      fb: null,
      fbReply: null,
      fbReplies: 0,
      remoteAt: Infinity,
      fbPending: false,
      upgradePending: false,
      vidReq: false,
      lastVideoReq: -Infinity,
      widened: false,
      relayOnly: false,
      stun: [],
      creds: null,
      credUser: null,
      refreshDueAt: Infinity,
      rec: this.d.log?.begin({ outgoing: p.outgoing, video: p.video, mode: this.d.iceMode() }),
      mediaTries: 0,
      agg: new StatsAgg(),
      restarts: 0,
      t0: this.d.now(),
      timedOut: false,
      iceFailed: false,
      channel: null,
      pc: null,
      local: null,
      remote: null,
      accepted: false,
      pinned: null,
      remoteSet: false,
      pendingIce: [],
      iceBatch: [],
      timers: {
        ring: null,
        connect: null,
        iceFlush: null,
        grace: null,
        budget: null,
        attempt: null,
        refresh: null,
        hb: null,
        alive: null,
        accept: null,
        answerWd: null,
        restart1: null,
        restart2: null,
        dtls: null,
        slow: null,
        stats: null,
        agg: null,
        fb: null,
        fbRs: null,
        fbWait: null,
        vidWait: null,
        camNote: null,
      },
      negotiating: false,
      direct: false,
      directFailed: false,
      done: false,
    };
  }

  // ---- outgoing -------------------------------------------------------------------------------------------------

  /** Call from a tap handler: the first thing it does is ask for the microphone (user gesture). */
  async startCall(chatId: string, peerUserId: string, video: boolean): Promise<void> {
    if (this.busy) return;
    const { callId, callKey } = newCallIds();
    const s = this.mk({ callId, chatId, peer: peerUserId, video, outgoing: true });
    this.sess = s;
    this.state = { ...IDLE };
    this.set({ phase: 'outgoing', callId, chatId, peerUserId, video, outgoing: true });
    let stream: MediaStream;
    try {
      stream = await this.d.getMedia(video, 'user');
    } catch (e) {
      return this.finish(s, isPermissionError(e) ? 'denied' : 'unavailable');
    }
    if (s.done) return stopStream(stream);
    s.local = stream;
    this.set({ localStream: stream });
    const ch = this.d.makeChannel({ callId, callKey, role: 'caller', peerUserId });
    if (!ch) return this.finish(s, 'unavailable');
    s.channel = ch;
    try {
      // pre-warm: the peer connection (and its TURN allocation pool) exists before the callee answers; nothing is sent to the peer by it
      await this.ensurePeer(s);
    } catch {
      return this.finish(s, 'unavailable');
    }
    if (s.done) return;
    // the relay `ring` goes out BEFORE the stored message: the server sees an offline callee's relay frame as "incoming call" and
    // coalesces the generic "new message" push of the call message into it
    const sent = await this.sealAndSend(ch, peerUserId, callId, { t: 'ring' });
    if (s.done) return;
    // offline: the invite would be queued and go out later with a fresh server time, ringing the callee for a call that is long over
    if (!sent) return this.finish(s, 'failed');
    try {
      await this.d.sendCallMessage(chatId, { callId, callKey: toBase64Url(callKey), video, hb: true });
    } catch {
      return this.finish(s, 'failed');
    }
    if (s.done) return;
    this.timer(s, 'ring', RING_TIMEOUT_MS, () => {
      void this.send(s, { t: 'hangup' });
      this.finish(s, 'noanswer');
    });
    this.beat(s);
  }

  /** Caller liveness: `ring` every 5 s until the call is accepted or over (the callee's alive timer needs a frame every 15 s). */
  private beat(s: Sess): void {
    this.timer(s, 'hb', HEARTBEAT_MS, () => {
      if (s.accepted) return;
      void this.send(s, { t: 'ring' });
      this.beat(s);
    });
  }

  /** Callee: a valid frame from the caller arrived, the caller is alive. */
  private touchAlive(s: Sess): void {
    if (s.hb && !s.outgoing && !s.accepted && s.timers.alive) this.timer(s, 'alive', ALIVE_MS, () => this.finish(s, 'missed'));
  }

  // ---- incoming -------------------------------------------------------------------------------------------------

  /** A stored `call` chat message arrived (live or catch-up). Messages older than a minute are history and never ring. */
  onCallMessage(m: CallMessage): void {
    if (m.outgoing || !m.direct) return;
    const age = (this.d.serverNow ?? this.d.now)() - m.ts;
    if (age > FRESH_MS || age < -FRESH_MS) return;
    if (this.seen.includes(m.callId) || this.ended.has(m.callId) || this.d.known?.(m.callId)) return;
    const now = this.d.now();
    const recent = (this.rings.get(m.fromUserId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= MAX_RINGS_PER_MIN) {
      this.rings.set(m.fromUserId, recent);
      return; // flood: no ring, no busy reply, no history entry
    }
    recent.push(now);
    this.rings.set(m.fromUserId, recent);
    this.seen.push(m.callId);
    if (this.seen.length > 64) this.seen.shift();
    let key: Uint8Array;
    try {
      key = fromBase64Url(m.callKey);
    } catch {
      return;
    }
    if (key.length !== 32 || m.callId.length === 0 || m.callId.length > 64) return;

    const cur = this.busy ? this.sess : null;
    if (cur) {
      if (cur.peer === m.fromUserId && cur.outgoing && !cur.accepted && cur.callId !== m.callId) {
        // glare: both rang each other. The smaller callId wins; the loser drops its call and answers the winner.
        if (m.callId < cur.callId) this.takeOver(cur, m, key);
        return;
      }
      const ch = this.d.makeChannel({ callId: m.callId, callKey: key, role: 'callee', peerUserId: m.fromUserId });
      this.markEnded(m.callId);
      if (ch) void this.sealAndSend(ch, m.fromUserId, m.callId, { t: 'busy' });
      this.d.record(m.callId, { reason: 'missed', outgoing: false, durationMs: 0 });
      return;
    }
    const ch = this.d.makeChannel({ callId: m.callId, callKey: key, role: 'callee', peerUserId: m.fromUserId });
    if (!ch) return;
    const s = this.mk({ callId: m.callId, chatId: m.chatId, peer: m.fromUserId, video: m.video, outgoing: false, hb: m.hb, ringAt: now });
    s.channel = ch;
    this.sess = s;
    this.state = { ...IDLE };
    this.set({ phase: 'incoming', callId: m.callId, chatId: m.chatId, peerUserId: m.fromUserId, video: m.video, outgoing: false });
    // a call that was rung while we were away (opened from a push) only has the rest of its 45 s
    this.timer(s, 'ring', Math.max(1000, RING_TIMEOUT_MS - Math.max(0, age)), () => this.finish(s, 'missed'));
    if (s.hb) this.timer(s, 'alive', ALIVE_MS, () => this.finish(s, 'missed'));
    this.drainEarly(s);
    void this.send(s, { t: 'ringing' }); // once: the caller shows "Ringing" instead of "Calling"
    void this.ensurePeer(s).catch(() => undefined); // pre-warm (no tracks, nothing sent); a failure is retried by accept()
  }

  private takeOver(mine: Sess, m: CallMessage, key: Uint8Array): void {
    const ch = this.d.makeChannel({ callId: m.callId, callKey: key, role: 'callee', peerUserId: m.fromUserId });
    if (!ch) return;
    void this.send(mine, { t: 'hangup' });
    this.clearTimers(mine);
    mine.done = true;
    this.closePc(mine);
    mine.rec?.end('glare');
    this.markEnded(mine.callId);
    const stream = mine.local;
    const s = this.mk({ callId: m.callId, chatId: m.chatId, peer: m.fromUserId, video: mine.video || m.video, outgoing: false, hb: m.hb });
    s.channel = ch;
    s.local = stream;
    this.sess = s;
    this.state = { ...IDLE };
    this.set({ phase: 'incoming', callId: m.callId, chatId: m.chatId, peerUserId: m.fromUserId, video: m.video, outgoing: false, localStream: stream });
    this.drainEarly(s);
    // we already hold the microphone (our own tap): answer without a second prompt
    if (stream) void this.accept();
    else {
      this.timer(s, 'ring', RING_TIMEOUT_MS, () => this.finish(s, 'missed'));
      if (s.hb) this.timer(s, 'alive', ALIVE_MS, () => this.finish(s, 'missed'));
    }
  }

  /** Tap on Accept. `accept` goes out FIRST; the microphone is opened in parallel and the early offer waits for it. */
  async accept(): Promise<void> {
    const s = this.sess;
    if (!s || s.done || s.outgoing || s.accepted) return;
    s.accepted = true;
    this.d.clearTimer(s.timers.ring);
    this.d.clearTimer(s.timers.alive);
    s.timers.alive = null;
    this.set({ phase: 'connecting' });
    void this.send(s, { t: 'accept', v: 2 });
    this.resendAccept(s);
    this.timer(s, 'connect', CONNECT_TIMEOUT_MS, () => this.timeoutConnect(s));
    this.timer(s, 'slow', SLOW_HINT_MS, () => this.set({ slow: true }));
    this.drainEarly(s);
    if (!s.local) {
      try {
        s.local = await this.d.getMedia(s.video, 'user');
      } catch (e) {
        if (!s.done) {
          // the caller already knows we accepted: say hangup, not decline
          void this.send(s, { t: 'hangup' });
          this.finish(s, isPermissionError(e) ? 'denied' : 'unavailable');
        }
        return;
      }
      if (s.done) return stopStream(s.local);
      this.set({ localStream: s.local });
    }
    try {
      await this.ensurePeer(s);
    } catch {
      return this.fail(s);
    }
    if (s.done) return;
    this.queue = this.queue.then(() => this.applyStash(s)).catch(() => undefined);
  }

  /** A lost `accept` would leave the caller ringing while we say "Connecting": repeat it until the offer arrives (a duplicate is ignored by the caller). */
  private resendAccept(s: Sess): void {
    this.timer(s, 'accept', ACCEPT_RESEND_MS, () => {
      if (s.gotOffer) return;
      void this.send(s, { t: 'accept' });
      this.resendAccept(s);
    });
  }

  decline(): void {
    const s = this.sess;
    if (!s || s.done || s.outgoing) return;
    void this.send(s, { t: 'decline' });
    this.finish(s, 'declined');
  }

  hangup(): void {
    const s = this.sess;
    if (!s || s.done) return;
    void this.send(s, { t: 'hangup' });
    this.finish(s, 'hangup');
  }

  /** Clears the end screen (state -> idle). */
  dismiss(): void {
    if (this.state.phase === 'ended') {
      this.sess = null;
      this.state = { ...IDLE };
      this.set({});
    }
  }

  /** Stops everything without signalling (engine stopped / app locked). */
  shutdown(): void {
    const s = this.sess;
    if (s && !s.done) this.finish(s, 'failed');
    this.dismiss();
  }

  // ---- relay frames ---------------------------------------------------------------------------------------------

  /** An ephemeral `call` relay frame from the server. Processed strictly in arrival order. */
  onRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): void {
    this.queue = this.queue.then(() => this.handleRelay(f)).catch(() => undefined);
  }

  private async handleRelay(f: { fromUser: string; callId: string; blob: Uint8Array }): Promise<void> {
    const s = this.sess;
    if (s && !s.done && s.callId === f.callId) {
      if (f.fromUser !== s.peer) return;
      return this.handleBlob(s, f.blob);
    }
    if (s && s.callId === f.callId) return; // ended call: late frames are ignored
    if (this.ended.has(f.callId)) return; // an earlier call of this session: its late frames are not "early" frames of a new one
    // the stored call message that carries the key may still be on its way (decrypt pipeline): hold a few frames
    const now = this.d.now();
    for (const [id, e] of this.early) if (now - e.at > FRESH_MS) this.early.delete(id);
    let e = this.early.get(f.callId);
    if (!e) {
      if (this.early.size >= MAX_EARLY_CALLS) return;
      let mine = 0;
      for (const x of this.early.values()) if (x.from === f.fromUser) mine++;
      if (mine >= MAX_EARLY_PER_PEER) return;
      e = { at: now, from: f.fromUser, frames: [] };
      this.early.set(f.callId, e);
    }
    if (e.from === f.fromUser && e.frames.length < MAX_EARLY_FRAMES) e.frames.push(f.blob);
  }

  private drainEarly(s: Sess): void {
    const e = this.early.get(s.callId);
    if (!e) return;
    this.early.delete(s.callId);
    if (e.from !== s.peer) return;
    for (const b of e.frames) this.queue = this.queue.then(() => (s.done ? undefined : this.handleBlob(s, b))).catch(() => undefined);
  }

  private async handleBlob(s: Sess, blob: Uint8Array): Promise<void> {
    if (!s.channel) return;
    let sig: Signal | null;
    try {
      sig = decodeSignal(await s.channel.open(blob));
    } catch {
      return; // forged, replayed, reordered or foreign: dropped silently (never reveals anything to the sender)
    }
    if (!sig || s.done) return;
    s.rec?.sig('rx', sig.t);
    this.touchAlive(s);
    try {
      await this.apply(s, sig);
    } catch {
      this.fail(s);
    }
  }

  private async apply(s: Sess, sig: Signal): Promise<void> {
    switch (sig.t) {
      case 'accept':
        if (!s.outgoing || !s.local) return;
        if (s.accepted) {
          // a repeated accept: our offer (or the answer to it) may have been lost
          s.rec?.dup('accept');
          if (s.offerSent && !s.remoteSet && this.d.now() - s.lastOfferResend >= OFFER_RESEND_GAP_MS) await this.resendOffer(s);
          return;
        }
        s.accepted = true;
        this.d.clearTimer(s.timers.ring);
        this.d.clearTimer(s.timers.hb);
        this.set({ phase: 'connecting' });
        this.timer(s, 'connect', CONNECT_TIMEOUT_MS, () => this.timeoutConnect(s));
        this.timer(s, 'slow', SLOW_HINT_MS, () => this.set({ slow: true }));
        await this.ensurePeer(s); // already built at call start; rebuilt when the warm-up failed
        await this.negotiate(s, false);
        return;
      case 'decline':
        if (s.outgoing && !s.accepted) this.finish(s, 'declined');
        return;
      case 'busy':
        if (s.outgoing && !s.accepted) this.finish(s, 'busy');
        return;
      case 'hangup':
        if (!s.outgoing && !s.accepted) {
          this.uncount(s);
          this.finish(s, 'missed');
        }
        else this.finish(s, s.accepted ? 'hangup' : 'declined');
        return;
      case 'ring':
        return;
      case 'ringing':
        if (s.outgoing && !s.accepted && !this.state.ringing) this.set({ ringing: true });
        return;
      case 'restart':
        if (s.outgoing && s.pc && s.accepted) await this.negotiate(s, true);
        return;
      case 'video':
        // the callee switched its camera on: the caller makes the offer that carries the new video section
        if (s.outgoing && s.pc && s.accepted && s.tracksAdded && this.d.now() - s.lastVideoReq > 3000) {
          s.lastVideoReq = this.d.now();
          this.ensureVideoSection(s);
          await this.negotiate(s, true, true);
        }
        return;
      case 'cam':
        if (s.accepted) this.set({ remoteCamOff: sig.off });
        return;
      case 'direct':
        // only the caller asks; a request before our answer to the offer exists, or from a stranger's replay, changes nothing
        if (!s.outgoing && s.accepted && s.pc && s.remoteSet) this.onDirect(s);
        return;
      case 'directok':
        if (s.outgoing && s.fb === 'asked' && this.state.startedAt === null) this.onDirectReply(s, true); // a reply that comes after we connected changes nothing
        return;
      case 'directno':
        if (s.outgoing && s.fb === 'asked') this.onDirectReply(s, false);
        return;
      case 'offer':
        if (s.outgoing || !s.accepted) return;
        s.gotOffer = true;
        this.d.clearTimer(s.timers.accept);
        s.timers.accept = null;
        if (!this.pin(s, sig.sdp)) return this.fail(s);
        // Accept raced the microphone / the peer connection: keep only the newest offer, it is applied once both are ready
        if (!s.pc || !s.tracksAdded) {
          s.stash = sig.sdp;
          return;
        }
        await this.onOffer(s, sig.sdp);
        return;
      case 'answer': {
        if (!s.outgoing || !s.pc || !s.accepted) return;
        if (!this.pin(s, sig.sdp)) return this.fail(s);
        const u = sdpUfrag(sig.sdp);
        // a resend of an answer we applied, or a stale answer (no local offer pending: stable) after two restarts: nothing to apply
        if ((u && u === s.remoteUfrag) || s.pc.signalingState === 'stable') {
          s.rec?.dup('answer');
          return;
        }
        await s.pc.setRemoteDescription({ type: 'answer', sdp: sig.sdp });
        const first = !s.remoteSet;
        s.remoteUfrag = u;
        s.remoteSet = true;
        this.d.clearTimer(s.timers.answerWd);
        s.timers.answerWd = null;
        void capVideo(s.pc);
        await this.flushIce(s);
        if (first) this.armFirstConnect(s);
        return;
      }
      case 'ice':
        if (!s.accepted) return;
        if (s.pendingIce.length < MAX_REMOTE_ICE) s.pendingIce.push(...sig.c.slice(0, MAX_REMOTE_ICE - s.pendingIce.length));
        if (s.remoteSet && s.pc) await this.flushIce(s);
        return;
    }
  }

  /** Callee: apply an offer. The same `ice-ufrag` as the applied one is a duplicate (resend of a lost offer): answer again, no SRD. */
  private async onOffer(s: Sess, sdp: string): Promise<void> {
    const pc = s.pc;
    if (!pc) return;
    if (!this.pin(s, sdp)) return this.fail(s);
    const u = sdpUfrag(sdp);
    if (u && u === s.remoteUfrag) {
      s.rec?.dup('offer');
      await this.resendAnswer(s);
      return;
    }
    const restart = s.remoteSet;
    if (restart) s.restarts++;
    if (s.vidReq) {
      // the caller answered our camera request with a new offer
      s.vidReq = false;
      this.d.clearTimer(s.timers.vidWait);
      s.timers.vidWait = null;
    }
    await pc.setRemoteDescription({ type: 'offer', sdp });
    s.remoteUfrag = u;
    if (!s.remoteSet) s.remoteAt = this.d.now();
    s.remoteSet = true;
    await this.flushIce(s);
    const ans = await pc.createAnswer();
    if (restart) s.localCands = []; // a new ICE generation
    await pc.setLocalDescription(ans);
    void capVideo(pc);
    void this.send(s, { t: 'answer', sdp: ans.sdp ?? '', v: 2 });
  }

  /** The same answer again (new seal, new seq), taken from `localDescription` so it carries the candidates gathered since. */
  /** A resend must fit the receiver's size limit: drop non-relay candidate lines first, then relay ones from the end. Null when it still does not fit. */
  private fit(s: Sess, sdp: string | undefined): string | null {
    if (!sdp) return null;
    if (sdp.length <= MAX_SDP) return sdp;
    s.rec?.dup('trimmed');
    const lines = sdp.split('\r\n');
    const cand = (l: string): boolean => l.startsWith('a=candidate:');
    for (const keep of [(l: string) => l.includes(' typ relay'), () => false]) {
      for (let i = lines.length - 1; i >= 0 && lines.join('\r\n').length > MAX_SDP; i--) if (cand(lines[i]!) && !keep(lines[i]!)) lines.splice(i, 1);
    }
    const out = lines.join('\r\n');
    return out.length <= MAX_SDP ? out : null;
  }

  private async resendAnswer(s: Sess): Promise<void> {
    const sdp = this.fit(s, s.pc?.localDescription?.sdp);
    if (sdp) await this.send(s, { t: 'answer', sdp, v: 2 });
  }

  private async resendOffer(s: Sess): Promise<void> {
    const sdp = this.fit(s, s.pc?.localDescription?.sdp);
    if (!sdp || s.remoteSet) return;
    s.lastOfferResend = this.d.now();
    await this.send(s, { t: 'offer', sdp, v: 2 });
  }

  /** Caller: no answer 3 s and 6 s after the offer => the same offer again (only while no answer was applied). */
  private armAnswerWatchdog(s: Sess, n: number): void {
    this.timer(s, 'answerWd', ANSWER_RESEND_MS, () => {
      if (s.remoteSet) return;
      void this.resendOffer(s);
      if (n === 0) this.armAnswerWatchdog(s, 1);
    });
  }

  /** Caller, both descriptions set: still checking at 6 s and 14 s => ICE restart. */
  private armFirstConnect(s: Sess): void {
    FIRST_CONNECT_RESTART_MS.forEach((ms, i) =>
      this.timer(s, i === 0 ? 'restart1' : 'restart2', ms, () => {
        const st = s.pc?.iceConnectionState;
        if (this.state.startedAt !== null || (st !== 'new' && st !== 'checking')) return;
        void this.restart(s);
      }),
    );
    this.timer(s, 'fb', FALLBACK_DIRECT_MS, () => this.askDirect(s));
  }

  // ---- direct-connection fallback (ADR-008) ---------------------------------------------------------------------------

  /** Caller, first connect only: still not connected 12 s after both descriptions were set => ask the callee (once per call). */
  private askDirect(s: Sess): void {
    if (s.fb !== null || !s.outgoing || !s.relayOnly || !s.stun.length || !s.remoteSet || this.state.startedAt !== null) return;
    if (!this.d.fallback?.()) return; // the switch is read now: turned off in the meantime means nothing is sent
    s.fb = 'asked'; // no hint yet: it shows once the callee agreed (a refusal or silence must not flash a promise)
    void this.send(s, { t: 'direct' });
    this.timer(s, 'fbRs', FALLBACK_RESEND_MS, () => {
      if (s.fb === 'asked') void this.send(s, { t: 'direct' });
    });
    this.timer(s, 'fbWait', FALLBACK_WAIT_MS, () => {
      if (s.fb !== 'asked') return;
      s.fb = 'done';
      s.rec?.fallback('noreply'); // an old callee drops the unknown frame: the call simply stays relay-only
    });
  }

  /** Callee: the caller asks. Our answer is decided once (setting on and not connected yet) and repeated for duplicates, at most 3 times. */
  private onDirect(s: Sess): void {
    if (s.fbReplies >= FALLBACK_MAX_REPLIES) return;
    s.fbReplies++;
    if (s.fbReply === null) {
      // honest callers ask 12 s after their answer; a request earlier than FALLBACK_CALLEE_MIN_MS after our own offer is refused, as is any request on a connected call
      // media up (DTLS done) refuses; ICE connected with DTLS stuck is exactly the case the fallback exists for
      const up = this.state.startedAt !== null || s.pc?.connectionState === 'connected';
      const yes = !up && this.d.now() - s.remoteAt >= FALLBACK_CALLEE_MIN_MS && !!this.d.fallback?.() && this.agree(s);
      s.fbReply = yes ? 'directok' : 'directno';
      if (yes) {
        s.fb = 'agreed';
        if (s.relayOnly) this.set({ tryingDirect: true });
      }
      s.rec?.fallback(yes ? 'agreed' : 'refused');
    }
    void this.send(s, { t: s.fbReply });
  }

  /** Caller: the answer to our request (only while we are waiting for it). */
  private onDirectReply(s: Sess, yes: boolean): void {
    for (const k of ['fbRs', 'fbWait'] as const) {
      this.d.clearTimer(s.timers[k]);
      s.timers[k] = null;
    }
    if (!yes) {
      s.fb = 'done';
      s.rec?.fallback('refused');
      this.set({ tryingDirect: false });
      return;
    }
    if (!this.agree(s)) {
      s.fb = 'done';
      s.rec?.fallback('failed');
      this.set({ tryingDirect: false });
      return;
    }
    s.fb = 'agreed';
    s.rec?.fallback('agreed');
    this.set({ tryingDirect: true });
    // this restart is the last one: the 14 s watchdog restart would throw the new checks away
    for (const k of ['restart1', 'restart2'] as const) {
      this.d.clearTimer(s.timers[k]);
      s.timers[k] = null;
    }
    void this.restart(s);
  }

  /** Both sides agreed: from now on host/srflx candidates may be gathered (the next ICE restart) and the STUN servers are used. */
  private agree(s: Sess): boolean {
    if (!s.relayOnly) return true; // already direct (STUN-only or the saved Direct setting): nothing to widen
    if (!s.pc || !s.creds) return false;
    try {
      s.pc.setConfiguration(rtcFallbackConfig(s.creds, s.stun));
    } catch {
      return false;
    }
    s.widened = true;
    return true;
  }

  private async applyStash(s: Sess): Promise<void> {
    if (s.done || s.stash === null || !s.pc || !s.tracksAdded) return;
    const sdp = s.stash;
    s.stash = null;
    try {
      await this.onOffer(s, sdp);
    } catch {
      this.fail(s);
    }
  }

  /** The DTLS fingerprint of the peer is pinned by the first signed SDP; a later SDP (ICE restart, resend) may not change it. */
  private pin(s: Sess, sdp: string): boolean {
    const fp = sdpFingerprints(sdp).join('|');
    if (!fp) return false;
    if (s.pinned === null) s.pinned = fp;
    return s.pinned === fp;
  }

  private async flushIce(s: Sess): Promise<void> {
    const list = s.pendingIce.splice(0);
    for (const c of list) {
      try {
        await s.pc?.addIceCandidate(c);
      } catch {
        /* a bad candidate must not break the call */
      }
    }
  }

  // ---- peer connection --------------------------------------------------------------------------------------------

  /** Builds the peer connection once (pre-warm: caller at call start, callee when the incoming screen shows) and adds the tracks when they exist. */
  private async ensurePeer(s: Sess): Promise<void> {
    s.peerP ??= this.buildPeer(s).catch((e: unknown) => {
      s.peerP = null; // the next caller retries
      throw e;
    });
    await s.peerP;
    if (s.done) return;
    if (s.pc && s.local && !s.tracksAdded) {
      for (const t of s.local.getTracks()) s.pc.addTrack(t, s.local);
      s.tracksAdded = true;
    }
  }

  private async buildPeer(s: Sess): Promise<void> {
    const creds = await this.d.turn.get();
    if (s.done || s.pc) return;
    const pc = this.d.createPeer(rtcConfig(creds, this.d.iceMode()));
    s.pc = pc;
    s.direct = !!creds.direct;
    s.relayOnly = !creds.direct && this.d.iceMode() === 'relay';
    s.creds = creds;
    s.stun = cleanStun(creds.stun);
    s.credUser = creds.username;
    if (s.rec) {
      if (creds.direct) s.rec.r.mode = 'stun';
      s.rec.urls(creds.urls);
    }
    pc.onicecandidate = (e) => {
      if (s.done) return;
      if (e.candidate) {
        const c = { candidate: e.candidate.candidate, sdpMid: e.candidate.sdpMid, sdpMLineIndex: e.candidate.sdpMLineIndex };
        s.rec?.candidate(c.candidate);
        if (s.localCands.length < MAX_LOCAL_CANDS) s.localCands.push(c);
        s.iceBatch.push(c);
        if (s.iceBatch.length >= 8) this.flushBatch(s);
        else this.timer(s, 'iceFlush', 40, () => this.flushBatch(s));
      } else {
        this.flushBatch(s);
        this.resendAllCandidates(s);
      }
    };
    pc.onicecandidateerror = (e) => s.rec?.iceError(e.errorCode);
    pc.onicegatheringstatechange = () => s.rec?.state('gather', pc.iceGatheringState);
    pc.ontrack = (e) => {
      if (s.done) return;
      let r = s.remote;
      if (!r) r = e.streams[0] ?? (typeof MediaStream !== 'undefined' ? new MediaStream() : null);
      if (!r) return;
      if (!r.getTracks().includes(e.track)) r.addTrack?.(e.track);
      s.remote = r;
      if (e.track.kind === 'video' && !s.video) {
        // the peer switched its camera on during an audio call: from now on this is a video call for us too
        s.video = true;
        this.set({ video: true, cameraOff: !s.local?.getVideoTracks().length });
      }
      if (e.track.kind === 'video') this.set({ remoteCamOff: false });
      this.set({ remoteStream: r });
    };
    pc.oniceconnectionstatechange = () => this.onIce(s, pc.iceConnectionState);
    pc.onconnectionstatechange = () => this.onConn(s, pc.connectionState);
    if (!s.direct) this.scheduleRefresh(s); // STUN-only credentials never expire: no needless ICE restart in a running call
  }

  private flushBatch(s: Sess): void {
    this.d.clearTimer(s.timers.iceFlush);
    s.timers.iceFlush = null;
    if (!s.iceBatch.length) return;
    void this.send(s, { t: 'ice', c: s.iceBatch.splice(0) });
  }

  /** End of gathering: ALL candidates of this generation again, in chunks of at most MAX_ICE, the last one marked `end` (a lost ice frame is repaired). */
  private resendAllCandidates(s: Sess): void {
    const all = s.localCands;
    if (!all.length) {
      void this.send(s, { t: 'ice', c: [], end: true });
      return;
    }
    for (let i = 0; i < all.length; i += MAX_ICE) {
      const last = i + MAX_ICE >= all.length;
      const c = all.slice(i, i + MAX_ICE);
      void this.send(s, last ? { t: 'ice', c, end: true } : { t: 'ice', c });
    }
  }

  private async negotiate(s: Sess, restart: boolean, upgrade = false): Promise<void> {
    if (!s.pc) return;
    if (s.negotiating) {
      if (upgrade) s.upgradePending = true; // the offer in flight does not carry the new video section: one more right after it
      if (restart && s.fb === 'agreed') s.fbPending = true; // the agreed direct restart must happen with the new configuration, exactly once
      return;
    }
    s.negotiating = true;
    if (restart) s.restarts++;
    try {
      const offer = await s.pc.createOffer(restart ? { iceRestart: true } : undefined);
      if (restart) s.localCands = []; // a new ICE generation
      await s.pc.setLocalDescription(offer);
      s.offerSent = true;
      if (!(await this.send(s, { t: 'offer', sdp: offer.sdp ?? '', v: 2 })) && !restart) this.fail(s);
      else if (!restart && !s.remoteSet) this.armAnswerWatchdog(s, 0);
    } finally {
      s.negotiating = false;
      if (s.fbPending && !s.done) {
        s.fbPending = false;
        void this.negotiate(s, true);
      }
      if (s.upgradePending && !s.done) {
        s.upgradePending = false;
        void this.negotiate(s, true, true);
      }
    }
  }

  private mediaUp(s: Sess): boolean {
    // a browser without connectionState falls back to the ICE state alone
    return !s.pc || typeof s.pc.connectionState !== 'string' || s.pc.connectionState === 'connected';
  }

  private onIce(s: Sess, st: string): void {
    if (s.done) return;
    s.rec?.state('ice', st);
    if (st === 'connected' || st === 'completed') {
      if (this.mediaUp(s)) this.goActive(s);
      else this.armDtls(s);
    } else if (st === 'disconnected') this.onLost(s);
    else if (st === 'failed') {
      s.iceFailed = true;
      this.onFailed(s);
    }
  }

  private onConn(s: Sess, st: string): void {
    if (s.done) return;
    s.rec?.state('conn', st);
    if (st === 'connected') this.goActive(s);
    else if (st === 'disconnected') this.onLost(s);
    else if (st === 'failed') this.onFailed(s);
  }

  private onLost(s: Sess): void {
    if (this.state.startedAt !== null) this.timer(s, 'grace', 2500, () => this.startReconnect(s));
  }
  private onFailed(s: Sess): void {
    if (this.state.startedAt !== null) this.startReconnect(s);
    else this.failConnect(s);
  }

  /** `active` means DTLS is up (connectionState connected), not just that ICE found a pair. */
  private goActive(s: Sess): void {
    if (this.state.phase === 'active') return;
    for (const k of ['connect', 'grace', 'budget', 'attempt', 'dtls', 'slow', 'restart1', 'restart2', 'answerWd', 'fb', 'fbRs', 'fbWait'] as const) {
      this.d.clearTimer(s.timers[k]);
      s.timers[k] = null;
    }
    if (s.fb === 'asked') s.fb = 'done'; // connected while waiting: a late reply must not widen a working call
    if (s.fb === 'agreed') s.rec?.fallback('connected');
    this.set({ phase: 'active', startedAt: this.state.startedAt ?? this.d.now(), slow: false, tryingDirect: false });
    if (s.rec && s.mediaTries === 0) this.pollMedia(s);
    if (!s.timers.agg) this.armAgg(s);
  }

  /** Call details: one cheap `getStats()` every 2 s while the call is up (aggregates only, nothing is kept per sample). */
  private armAgg(s: Sess): void {
    this.timer(s, 'agg', 2000, () => {
      void this.sampleSess(s).finally(() => !s.done && this.armAgg(s));
    });
  }
  private async sampleSess(s: Sess, pc: PeerLike | null = s.pc): Promise<void> {
    if (!pc) return;
    try {
      s.agg.add(await pc.getStats(), this.d.now());
    } catch {
      /* stats are best effort */
    }
  }

  /** Call details card (live): takes a sample now. Resolves when the aggregates are updated. */
  sample(): Promise<void> {
    const s = this.sess;
    return s && !s.done ? this.sampleSess(s) : Promise.resolve();
  }

  /** Call details card (live): the summary of the current call so far, null when there is none. */
  liveSummary(): CallSummary | null {
    const s = this.sess;
    return s ? this.summaryOf(s, null, this.sess === s ? this.state.startedAt : null, this.d.now()) : null;
  }

  private summaryOf(s: Sess, end: string | null, startedAt: number | null, now: number): CallSummary {
    return buildSummary(s.agg, { now, video: s.video, outgoing: s.outgoing, startedAt, end, pinned: s.pinned !== null, restarts: s.restarts, connMs: startedAt === null ? null : startedAt - s.t0, rec: s.rec });
  }

  /** ICE is connected but DTLS is not: after 8 s restart ICE once and remember the stall for the diagnostics (the 30 s limit still applies). */
  private armDtls(s: Sess): void {
    if (s.timers.dtls) return;
    this.timer(s, 'dtls', DTLS_STALL_MS, () => {
      if (this.mediaUp(s)) return;
      s.dtlsStuck = true;
      s.rec?.state('dtls', 'stuck');
      // only the caller restarts (it alone creates offers); the callee just records the stall so both sides do not restart at once
      if (s.outgoing && !s.dtlsRestarted) {
        s.dtlsRestarted = true;
        void this.restart(s);
      }
    });
  }

  /** Diagnostics only: samples getStats until the first inbound byte (selected pair, RTT, time to first media). */
  private pollMedia(s: Sess): void {
    this.timer(s, 'stats', 500, () => {
      void (async () => {
        const pc = s.pc;
        if (!pc || !s.rec) return;
        s.mediaTries++;
        try {
          s.rec.stats(summarizeStats(await pc.getStats()));
        } catch {
          /* stats are best effort */
        }
        if (!s.done && !s.rec.hasMedia && s.mediaTries < 20) this.pollMedia(s);
      })();
    });
  }

  /** Calm "Reconnecting": ICE restart now and every 8 s, give up after 30 s. */
  private startReconnect(s: Sess): void {
    if (s.done || s.timers.budget) return;
    this.set({ phase: 'reconnecting' });
    this.timer(s, 'budget', RECONNECT_BUDGET_MS, () => this.fail(s));
    const attempt = (): void => {
      if (s.done) return;
      void this.restart(s);
      this.timer(s, 'attempt', 8000, attempt);
    };
    attempt();
  }

  private async restart(s: Sess): Promise<void> {
    try {
      if (s.outgoing) await this.negotiate(s, true);
      else void this.send(s, { t: 'restart' });
    } catch {
      /* next attempt */
    }
  }

  /** The network came back (online event, tab visible): try right away. */
  networkChanged(): void {
    const s = this.sess;
    if (!s || s.done || !s.pc || this.state.startedAt === null) return;
    if (s.pc.iceConnectionState !== 'connected' && s.pc.iceConnectionState !== 'completed') this.startReconnect(s);
  }

  /** The page became visible: background timers are throttled, so a credential refresh that fell due meanwhile runs now. */
  onVisible(): void {
    void this.recoverMic();
    const s = this.sess;
    if (!s || s.done || !s.pc || s.direct) return;
    if (this.d.now() >= s.refreshDueAt) {
      this.d.clearTimer(s.timers.refresh);
      s.timers.refresh = null;
      void this.refreshCreds(s);
    }
  }

  /** TURN credentials expire (1 h): refresh at 50 % of the lifetime, push them to the connection and restart ICE (once the call negotiates). */
  private scheduleRefresh(s: Sess): void {
    const wait = this.d.turn.nextRefreshIn();
    if (!wait) return;
    s.refreshDueAt = this.d.now() + wait;
    this.timer(s, 'refresh', wait, () => void this.refreshCreds(s));
  }

  private async refreshCreds(s: Sess): Promise<void> {
    s.refreshDueAt = Infinity;
    try {
      const c = await this.d.turn.get(true);
      if (s.done) return;
      s.pc?.setConfiguration(s.widened ? rtcFallbackConfig(c, s.stun) : rtcConfig(c, this.d.iceMode()));
      s.creds = c;
      s.credUser = c.username;
      if (s.accepted && s.remoteSet) await this.restart(s);
    } catch {
      s.refreshDueAt = this.d.now() + 30_000;
      this.timer(s, 'refresh', 30_000, () => this.scheduleRefresh(s));
      return;
    }
    this.scheduleRefresh(s);
  }

  // ---- controls ---------------------------------------------------------------------------------------------------

  private micFixing = false;
  /**
   * iOS (and some Android builds) pause the microphone while the page is in the background: the track goes `muted`, and after ~30 s
   * `ended`, and it may stay that way when the user returns. Called when the page is visible again: a live, unmuted track is left alone;
   * a muted one gets a moment to resume by itself; otherwise a fresh microphone track is captured and swapped into the sender, so the
   * other person hears us again without a hang-up. The user's own mute choice is kept.
   */
  async recoverMic(): Promise<void> {
    const s = this.sess;
    if (!s || s.done || !s.local || !s.pc || !s.tracksAdded || this.micFixing) return;
    const old = s.local.getAudioTracks()[0];
    if (!old) return;
    const healthy = (t: MediaStreamTrack) => t.readyState === 'live' && !t.muted;
    if (healthy(old)) return;
    this.micFixing = true;
    try {
      if (old.readyState === 'live') {
        // give the system a moment to unmute it itself
        for (let i = 0; i < 6 && !healthy(old); i++) await new Promise<void>((r) => this.d.setTimer(r, 250));
        if (healthy(old) || s.done) return;
      }
      let ns: MediaStream;
      try {
        ns = await this.d.getMedia(false, 'user');
      } catch {
        return; // still denied or busy (e.g. a phone call): the next return to the page tries again
      }
      const nt = ns.getAudioTracks()[0];
      if (!nt || s.done) return stopStream(ns);
      nt.enabled = !this.state.muted;
      const sender = s.pc.getSenders().find((x) => x.track === old || x.track?.kind === 'audio');
      try {
        await sender?.replaceTrack(nt);
      } catch {
        nt.stop();
        return;
      }
      if (s.done) return nt.stop(); // the call ended while the swap was running: its teardown already stopped the old tracks
      nt.enabled = !this.state.muted; // the user may have (un)muted during the await
      s.local.removeTrack(old);
      old.stop();
      s.local.addTrack(nt);
      for (const x of ns.getTracks()) if (x !== nt) x.stop();
      this.set({ localStream: s.local });
    } finally {
      this.micFixing = false;
    }
  }

  setMuted(m: boolean): void {
    this.sess?.local?.getAudioTracks().forEach((t) => (t.enabled = !m));
    this.set({ muted: m });
  }
  setCameraOff(off: boolean): void {
    const s = this.sess;
    // switching ON without any local video yet (the camera was never used in this call): open it now
    if (!off && s && !s.done && s.local && !s.local.getVideoTracks().length) {
      void this.enableCamera();
      return;
    }
    s?.local?.getVideoTracks().forEach((t) => (t.enabled = !off));
    this.set({ cameraOff: off });
    if (s && !s.done && s.accepted && s.local?.getVideoTracks().length) void this.send(s, { t: 'cam', off });
  }

  private camNote(s: Sess, n: 'failed' | 'nopeer'): void {
    this.set({ camNotice: n });
    this.d.clearTimer(s.timers.camNote);
    s.timers.camNote = this.d.setTimer(() => this.set({ camNotice: null }), 6000);
  }

  /** The caller needs a video section in its offer even when it has no camera of its own: a receive-only one. */
  private ensureVideoSection(s: Sess): void {
    const pc = s.pc;
    if (!pc?.addTransceiver) return;
    const has = pc.getTransceivers?.().some((t) => t.receiver.track?.kind === 'video');
    if (!has) pc.addTransceiver('video', { direction: 'recvonly' });
  }

  /**
   * Switch the camera on during a call that began as audio (or a video call whose camera was never opened here). The camera alone is
   * requested (a second microphone capture would mute the first on iOS); its track joins the same peer connection and the caller's next
   * offer, an ICE-restart-style offer the existing machinery already answers, carries the new video section. The callee asks the caller
   * for that offer with a `video` frame. Returns false when nothing was started.
   */
  async enableCamera(): Promise<boolean> {
    const s = this.sess;
    if (!s || s.done || !s.pc || !s.local || !s.tracksAdded || !s.accepted || this.camBusy) return false;
    if (this.state.phase !== 'active' && this.state.phase !== 'reconnecting') return false;
    const live = s.local.getVideoTracks().find((t) => t.readyState !== 'ended');
    if (live) {
      live.enabled = true;
      this.set({ cameraOff: false });
      void this.send(s, { t: 'cam', off: false });
      return true;
    }
    this.camBusy = true;
    try {
      let ns: MediaStream;
      try {
        ns = await this.d.getMedia(true, this.state.facing, false);
      } catch {
        this.camNote(s, 'failed');
        return false;
      }
      const vt = ns.getVideoTracks()[0];
      if (!vt || s.done || !s.pc) {
        stopStream(ns);
        if (!s.done) this.camNote(s, 'failed');
        return false;
      }
      for (const x of ns.getTracks()) if (x !== vt) x.stop();
      vt.enabled = true;
      s.local.addTrack(vt);
      s.pc.addTrack(vt, s.local);
      s.video = true;
      this.set({ video: true, cameraOff: false, localStream: s.local });
      if (s.outgoing) await this.negotiate(s, true, true);
      else {
        s.vidReq = true;
        void this.send(s, { t: 'video' });
        // an old peer ignores the frame: no offer ever comes, so switch the camera off again instead of lighting it for nothing
        this.d.clearTimer(s.timers.vidWait);
        s.timers.vidWait = this.d.setTimer(() => this.rollbackCamera(s), VIDEO_REQ_MS);
      }
      return true;
    } finally {
      this.camBusy = false;
    }
  }
  private camBusy = false;

  private rollbackCamera(s: Sess): void {
    s.timers.vidWait = null;
    if (!s.vidReq || s.done || !s.local) return;
    s.vidReq = false;
    for (const t of s.local.getVideoTracks()) {
      void s.pc?.getSenders().find((x) => x.track === t)?.replaceTrack(null).catch(() => undefined);
      t.stop();
      s.local.removeTrack(t);
    }
    const remoteVideo = !!s.remote?.getVideoTracks().length;
    if (!remoteVideo) s.video = false;
    this.set({ video: remoteVideo, cameraOff: true, localStream: s.local });
    this.camNote(s, 'nopeer');
  }
  async flipCamera(): Promise<void> {
    const s = this.sess;
    if (!s || s.done || !s.local || !s.video) return;
    const next = this.state.facing === 'user' ? 'environment' : 'user';
    let ns: MediaStream;
    try {
      ns = await this.d.getMedia(true, next, false);
    } catch {
      return;
    }
    const nv = ns.getVideoTracks()[0];
    if (!nv || s.done) return stopStream(ns);
    nv.enabled = !this.state.cameraOff;
    const sender = s.pc?.getSenders().find((x) => x.track?.kind === 'video');
    try {
      await sender?.replaceTrack(nv);
    } catch {
      nv.stop();
      return;
    }
    ns.getAudioTracks().forEach((t) => t.stop()); // keep the original microphone
    for (const o of s.local.getVideoTracks()) {
      o.stop();
      s.local.removeTrack(o);
    }
    s.local.addTrack(nv);
    this.set({ facing: next, localStream: s.local });
  }

  // ---- plumbing ---------------------------------------------------------------------------------------------------

  /** Seals and sends a frame; resolves with whether the relay took it (false: offline, sealing failed or no channel). */
  private send(s: Sess, sig: Signal): Promise<boolean> {
    s.rec?.sig('tx', sig.t);
    return this.sealAndSend(s.channel, s.peer, s.callId, sig);
  }

  private async sealAndSend(ch: CallChannel | null, to: string, callId: string, sig: Signal): Promise<boolean> {
    if (!ch) return false;
    try {
      // seq numbers are assigned in call order; the signing await may reorder sends, so serialise per channel
      const prev = this.sendChain.get(ch) ?? Promise.resolve();
      let ok = false;
      const next = prev.then(async () => {
        const blob = await ch.seal(encodeSignal(sig));
        this.drain(callId); // older frames that failed go first (the receiver wants increasing sequence numbers)
        ok = !this.pending.has(callId) && this.d.sendRelay(to, callId, blob);
        if (!ok) this.keep(to, callId, sig.t, blob);
      });
      this.sendChain.set(ch, next.catch(() => undefined));
      await next;
      return ok;
    } catch {
      return false; /* sealing failed: the peer's timers decide */
    }
  }
  private sendChain = new WeakMap<CallChannel, Promise<void>>();

  /** Remembers a frame the relay refused, to resend it when the connection is back. Rings and ICE candidates are cheap to lose. */
  private keep(to: string, callId: string, t: string, blob: Uint8Array): void {
    if (NOT_KEPT.has(t)) return;
    let p = this.pending.get(callId);
    if (!p) {
      if (this.pending.size >= MAX_PENDING) this.pending.delete(this.pending.keys().next().value as string);
      p = { to, items: [] };
      this.pending.set(callId, p);
    }
    if (t === 'accept' && p.items.some((i) => i.t === 'accept')) return; // the re-send timer produces many
    if (p.items.length >= MAX_PENDING) {
      const i = p.items.findIndex((x) => x.t === 'ice'); // candidates are the cheapest to lose
      p.items.splice(i >= 0 ? i : 0, 1);
    }
    p.items.push({ t, blob });
  }

  /** Resends what could not be sent: everything while the call is alive, only end frames for 45 s after it ended. */
  private drain(callId: string): void {
    const p = this.pending.get(callId);
    if (!p) return;
    const alive = !!this.sess && !this.sess.done && this.sess.callId === callId;
    if (!alive) {
      const at = this.ended.get(callId);
      if (at === undefined || this.d.now() - at > PENDING_END_MS) {
        this.pending.delete(callId);
        return;
      }
      p.items = p.items.filter((i) => END_FRAMES.has(i.t));
    }
    while (p.items.length) {
      if (!this.d.sendRelay(p.to, callId, p.items[0]!.blob)) return;
      p.items.shift();
    }
    this.pending.delete(callId);
  }

  /** The engine is connected again: resend the frames that failed while it was not. */
  flushPending(): void {
    for (const id of [...this.pending.keys()]) this.drain(id);
  }

  private markEnded(callId: string): void {
    this.ended.set(callId, this.d.now());
    if (this.ended.size > 64) this.ended.delete(this.ended.keys().next().value as string);
  }

  /** A call the caller cancelled within 10 s of ringing is not spam: it does not count against the per-minute limit. */
  private uncount(s: Sess): void {
    if (this.d.now() - s.ringAt >= QUICK_CANCEL_MS) return;
    const list = this.rings.get(s.peer);
    const i = list ? list.lastIndexOf(s.ringAt) : -1;
    if (list && i >= 0) list.splice(i, 1);
  }

  private fail(s: Sess): void {
    if (s.done) return;
    void this.send(s, { t: 'hangup' });
    this.finish(s, 'failed');
  }

  /** ICE never connected (failed or 30 s timeout). In STUN-only mode the end screen explains that the two networks cannot reach each other. */
  private failConnect(s: Sess): void {
    if (s.done) return;
    if (s.direct && this.state.startedAt === null) s.directFailed = true;
    this.fail(s);
  }

  /** ICE/DTLS never came up within 30 s. */
  private timeoutConnect(s: Sess): void {
    s.timedOut = true;
    this.failConnect(s);
  }

  private closePc(s: Sess): void {
    const pc = s.pc;
    if (!pc) return;
    pc.onicecandidate = pc.oniceconnectionstatechange = pc.ontrack = pc.onconnectionstatechange = pc.onicegatheringstatechange = pc.onicecandidateerror = null;
    pc.close();
  }

  /** The short enumerated end reason of the diagnostics (not the UI reason). */
  private diagReason(s: Sess, reason: EndReason): string {
    if (reason !== 'failed' && reason !== 'hangup') return reason;
    const rec = s.rec;
    if (reason === 'hangup') return this.state.startedAt !== null && rec && !rec.hasMedia && s.mediaTries >= 3 ? 'no-media' : 'hangup';
    if (s.dtlsStuck) return 'dtls-stuck';
    const noRelay = !!rec && rec.r.mode === 'relay' && !rec.relayed;
    if (s.timedOut) return noRelay ? 'no-relay' : 'timeout';
    if (s.iceFailed) return noRelay ? 'no-relay' : 'ice-failed';
    return 'failed';
  }

  private finish(s: Sess, reason: EndReason): void {
    if (s.done) return;
    s.done = true;
    this.clearTimers(s);
    // call details: one last sample from the still-open connection (the promise starts before close), the summary is saved when it settles
    const own = this.sess === s ? this.state.startedAt : null; // the state belongs to the CURRENT call: after a glare takeover it is not this session's
    const keep = this.d.saveInfo && (own !== null || (s.accepted && reason === 'failed'));
    const lastSample = keep && s.pc ? this.sampleSess(s) : Promise.resolve();
    this.closePc(s);
    if (s.fb === 'agreed' && this.state.startedAt === null) s.rec?.fallback('failed');
    s.rec?.end(this.diagReason(s, reason));
    stopStream(s.local);
    const startedAt = this.state.startedAt;
    const infoStartedAt = own;
    const durationMs = startedAt ? this.d.now() - startedAt : 0;
    this.early.delete(s.callId);
    this.markEnded(s.callId);
    if (this.sess === s) this.set({ phase: 'ended', endReason: reason, ringing: false, slow: false, tryingDirect: false, directFailed: reason === 'failed' && s.directFailed, localStream: null, remoteStream: null });
    this.d.record(s.callId, { reason, outgoing: s.outgoing, durationMs });
    if (keep) {
      const end = this.diagReason(s, reason);
      const at = this.d.now();
      void lastSample.then(() => {
        try {
          this.d.saveInfo?.(s.chatId, s.callId, this.summaryOf(s, end, infoStartedAt, at));
        } catch {
          /* details are best effort */
        }
      });
    }
  }
}

export { CallChannel };
