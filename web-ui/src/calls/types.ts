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
