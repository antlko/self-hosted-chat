import type { TurnCreds } from './types';

/** The subset of RTCPeerConnection the call logic uses (a fake implements it in tests). */
export interface PeerLike {
  iceConnectionState: string;
  /** Aggregate of ICE and DTLS: 'connected' only when media can flow. */
  connectionState: string;
  iceGatheringState: string;
  signalingState: string;
  /** Includes the candidates gathered so far; the source of every offer/answer resend. */
  localDescription: { type: string; sdp: string } | null;
  remoteDescription: { type: string; sdp: string } | null;
  onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null }) => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  onconnectionstatechange: (() => void) | null;
  onicegatheringstatechange: (() => void) | null;
  onicecandidateerror: ((e: { errorCode?: number }) => void) | null;
  ontrack: ((e: { track: MediaStreamTrack; streams: readonly MediaStream[] }) => void) | null;
  addTrack(track: MediaStreamTrack, stream: MediaStream): { track: MediaStreamTrack | null; replaceTrack(t: MediaStreamTrack | null): Promise<void> };
  createOffer(o?: { iceRestart?: boolean }): Promise<{ type: string; sdp?: string }>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(d: { type: string; sdp?: string }): Promise<void>;
  setRemoteDescription(d: { type: string; sdp: string }): Promise<void>;
  addIceCandidate(c: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null }): Promise<void>;
  setConfiguration(c: RTCConfiguration): void;
  getSenders(): { track: MediaStreamTrack | null; replaceTrack(t: MediaStreamTrack | null): Promise<void>; setParameters?(p: unknown): Promise<void>; getParameters?(): unknown }[];
  getStats(): Promise<{ forEach(cb: (v: Record<string, unknown>) => void): void }>;
  close(): void;
}

export type IceMode = 'relay' | 'all';

export const DIRECT_KEY = 'calls.direct';
/** 'Direct connection' (settings): exposes IP addresses to the peer; the default is relay-only. */
export function iceMode(): IceMode {
  try {
    return localStorage.getItem(DIRECT_KEY) === '1' ? 'all' : 'relay';
  } catch {
    return 'relay';
  }
}
export function setDirectConnection(on: boolean): void {
  try {
    if (on) localStorage.setItem(DIRECT_KEY, '1');
    else localStorage.removeItem(DIRECT_KEY);
  } catch {
    /* storage blocked: stays relay-only */
  }
}

export function rtcConfig(creds: TurnCreds, mode: IceMode): RTCConfiguration {
  if (creds.direct) {
    // STUN only: no credentials, no relay is possible, so the saved relay-only setting cannot apply. Only stun:/stuns: entries are used.
    const urls = creds.urls.filter((u) => /^stuns?:/i.test(u));
    return { iceServers: urls.length ? [{ urls }] : [], iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require', iceCandidatePoolSize: 1 };
  }
  return {
    iceServers: [{ urls: creds.urls, username: creds.username, credential: creds.password }],
    iceTransportPolicy: mode,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require',
    iceCandidatePoolSize: 1,
  };
}

export function createPeer(cfg: RTCConfiguration): PeerLike {
  return new RTCPeerConnection(cfg) as unknown as PeerLike;
}

export function rtcSupported(): boolean {
  return typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && globalThis.isSecureContext !== false;
}

// ---- media ----------------------------------------------------------------------------------------------------------

/** Conservative constraints: only `ideal` (never `exact`, which fails on old Android) and a modest size/rate for weak phones. */
export function mediaConstraints(video: boolean, facing: 'user' | 'environment' = 'user'): MediaStreamConstraints {
  return {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: video ? { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } : false,
  };
}

export type GetMedia = (video: boolean, facing?: 'user' | 'environment') => Promise<MediaStream>;
export const getMedia: GetMedia = (video, facing) => navigator.mediaDevices.getUserMedia(mediaConstraints(video, facing));

export function stopStream(s: MediaStream | null | undefined): void {
  s?.getTracks().forEach((t) => t.stop());
}

/** Caps the video bitrate (weak links, TURN quotas). Best effort. */
export async function capVideo(peer: PeerLike, bps = 700_000): Promise<void> {
  for (const s of peer.getSenders()) {
    if (s.track?.kind !== 'video' || !s.getParameters || !s.setParameters) continue;
    try {
      const p = s.getParameters() as { encodings?: { maxBitrate?: number }[] };
      if (!p.encodings?.length) p.encodings = [{}];
      p.encodings[0]!.maxBitrate = bps;
      await s.setParameters(p);
    } catch {
      /* unsupported */
    }
  }
}

/** Total inbound audio+video bytes (health checks, tests). */
export async function inboundBytes(peer: PeerLike): Promise<number> {
  let n = 0;
  (await peer.getStats()).forEach((r) => {
    if (r.type === 'inbound-rtp' && typeof r.bytesReceived === 'number') n += r.bytesReceived;
  });
  return n;
}

export function isPermissionError(e: unknown): boolean {
  const n = (e as { name?: string } | null)?.name;
  return n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError' || n === 'NotFoundError' || n === 'NotReadableError' || n === 'OverconstrainedError';
}
