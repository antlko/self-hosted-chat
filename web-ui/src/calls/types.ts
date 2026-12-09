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
/** A duplicate `accept` makes the caller resend its offer at most this often. */
export const OFFER_RESEND_GAP_MS = 2000;
