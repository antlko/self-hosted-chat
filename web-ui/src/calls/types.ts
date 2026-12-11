export type Phase = 'idle' | 'outgoing' | 'incoming' | 'connecting' | 'active' | 'reconnecting' | 'ended';

/** Why a call ended (drives the single calm line on the end screen and the missed-call history entry). */
export type EndReason =
  | 'hangup' // we or the peer ended an established call
  | 'declined' // the callee said no
  | 'busy' // the callee is in another call
  | 'noanswer' // caller side: nobody picked up in 45 s
  | 'missed' // callee side: we did not pick up (or the caller cancelled)
  | 'failed' // connection could not be (re)established
  | 'denied' // microphone / camera permission refused
  | 'unavailable'; // no TURN server / not supported / peer key unknown

export interface CallState {
  phase: Phase;
  callId: string | null;
  chatId: string | null;
  peerUserId: string | null;
  video: boolean;
  /** True when we placed the call. */
  outgoing: boolean;
  /** ms epoch when media first flowed (timer base), null before. */
  startedAt: number | null;
  muted: boolean;
  cameraOff: boolean;
  /** 'user' (front) or 'environment' (back); only meaningful with video. */
  facing: 'user' | 'environment';
  endReason: EndReason | null;
  /** Local presentation only: the call never connected and we were in STUN-only (direct) mode. Not sent anywhere. */
  directFailed: boolean;
  /** Caller: the callee's device reported that its incoming screen is showing (`ringing` signal). */
  ringing: boolean;
  /** Connecting for longer than SLOW_HINT_MS: the screen adds a "slow network" hint. */
  slow: boolean;
  /** A direct-connection fallback is running (agreed by both sides): the screen says so calmly. */
  tryingDirect: boolean;
  /** A calm one-line note about the camera that was just switched on mid-call (cleared after a few seconds). */
  camNotice: null | 'failed' | 'nopeer';
  /** The other person switched their camera off (their frames are black): the screen shows their avatar instead. */
  remoteCamOff: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
}

export const IDLE: CallState = {
  phase: 'idle',
  callId: null,
  chatId: null,
  peerUserId: null,
  video: false,
  outgoing: false,
  startedAt: null,
  muted: false,
  cameraOff: false,
  facing: 'user',
  endReason: null,
  directFailed: false,
  ringing: false,
  slow: false,
  tryingDirect: false,
  camNotice: null,
  remoteCamOff: false,
  localStream: null,
  remoteStream: null,
};

export interface TurnCreds {
  username: string;
  password: string;
  /** seconds */
  ttl: number;
  urls: string[];
  /** STUN-only mode (the server has no TURN): no credentials, peer-to-peer only, the peer sees our IP address. */
  direct?: boolean;
  /** Optional (new servers): up to 2 `stun:host:port` entries, used ONLY by the direct-connection fallback, never in the first configuration. */
  stun?: string[];
}

export const RING_TIMEOUT_MS = 45_000;
export const CONNECT_TIMEOUT_MS = 30_000;
export const RECONNECT_BUDGET_MS = 30_000;
/** A call message older than the ring timeout is history, not a ringing phone (the caller has already given up). */
export const FRESH_MS = RING_TIMEOUT_MS;

/** No `answer` this long after an offer: resend the same offer (twice: at 3 s and 6 s). */
export const ANSWER_RESEND_MS = 3000;
/** Caller: ICE restarts while the first connection is still checking, measured from the moment both descriptions are set. */
export const FIRST_CONNECT_RESTART_MS: readonly number[] = [6000, 14000];
/** ICE connected but DTLS not done after this long: one ICE restart, flagged `dtls-stuck` in the diagnostics. */
export const DTLS_STALL_MS = 8000;
/** Connecting for this long shows the "slow network" hint. */
export const SLOW_HINT_MS = 5000;
/** Caller: still not connected this long after both descriptions are set => ask the peer for a direct-connection fallback (ADR-008). */
export const FALLBACK_DIRECT_MS = 12_000;
/** Caller: no `directok`/`directno` this long after the request => stay relay-only for the rest of the call. */
export const FALLBACK_WAIT_MS = 3000;
/** The `direct` request is resent once, this long after the first (at most 2 resends are allowed; one fits the wait window). */
export const FALLBACK_RESEND_MS = 2000;
/** Callee: `direct` earlier than this after its own offer was applied is refused (a bit under the caller's 12 s: skew and latency). */
export const FALLBACK_CALLEE_MIN_MS = 10_000;
/** The callee answers at most this many `direct` frames per call (the request plus its resends). */
export const FALLBACK_MAX_REPLIES = 3;
/** A duplicate `accept` makes the caller resend its offer at most this often. */
export const OFFER_RESEND_GAP_MS = 2000;
