/** Plaintext payloads of the sealed `call` relay frames (see crypto/calls.ts for the envelope). */
export interface IceCand {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}
export type Signal =
  /** `v:2` marks an upgraded client (informational). */
  | { t: 'accept'; v?: 2 }
  | { t: 'decline' }
  | { t: 'busy' }
  | { t: 'hangup' }
  | { t: 'restart' }
  /** First frame of a call: wakes an offline callee's push (the server only sees relay frames, never message kinds). Ignored on receipt. */
  | { t: 'ring' }
  /** Callee -> caller, once, when the incoming screen is shown. Old clients drop it (unknown type). */
  | { t: 'ringing' }
  /** ADR-008, caller -> callee only: "may we try a direct connection?" Old clients drop it (unknown type). */
  | { t: 'direct' }
  /** Callee -> caller: yes (its IP may be exposed to the caller) / no. Only meaningful as the answer to our own `direct`. */
  | { t: 'directok' }
  | { t: 'directno' }
  /** Callee -> caller: "I switched my camera on, please renegotiate with a video section" (the caller always makes the offers). Old clients drop it. */
  | { t: 'video' }
  /** Either side: "my camera is switched off / on" (the picture is black frames while off). Old clients drop it (unknown type). */
  | { t: 'cam'; off: boolean }
  | { t: 'offer'; sdp: string; v?: 2 }
  | { t: 'answer'; sdp: string; v?: 2 }
  /** `end:true` marks the end of gathering: the sender has just resent all its candidates of the current generation. */
  | { t: 'ice'; c: IceCand[]; end?: true };

export const MAX_SDP = 20_000;
/** Candidates per `ice` frame (also the chunk size of the end-of-gathering resend). */
export const MAX_ICE = 32;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function encodeSignal(s: Signal): Uint8Array {
  return enc.encode(JSON.stringify(s));
}

/** Strict decode: unknown types, oversized SDP or malformed candidates return null. */
export function decodeSignal(b: Uint8Array): Signal | null {
  let o: unknown;
  try {
    o = JSON.parse(dec.decode(b));
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const r = o as Record<string, unknown>;
  switch (r.t) {
    case 'accept':
      return r.v === 2 ? { t: 'accept', v: 2 } : { t: 'accept' };
    case 'decline':
    case 'busy':
    case 'hangup':
    case 'restart':
    case 'ring':
    case 'ringing':
    case 'direct':
    case 'directok':
    case 'directno':
    case 'video':
      return { t: r.t };
    case 'cam':
      return typeof r.off === 'boolean' ? { t: 'cam', off: r.off } : null;
    case 'offer':
    case 'answer':
      if (typeof r.sdp !== 'string' || r.sdp.length === 0 || r.sdp.length > MAX_SDP) return null;
      return r.v === 2 ? { t: r.t, sdp: r.sdp, v: 2 } : { t: r.t, sdp: r.sdp };
    case 'ice': {
      if (!Array.isArray(r.c) || r.c.length > MAX_ICE) return null;
      const c: IceCand[] = [];
      for (const x of r.c as Record<string, unknown>[]) {
        if (typeof x?.candidate !== 'string' || x.candidate.length > 600) return null;
        if (x.sdpMid !== null && typeof x.sdpMid !== 'string') return null;
        if (x.sdpMLineIndex !== null && typeof x.sdpMLineIndex !== 'number') return null;
        c.push({ candidate: x.candidate, sdpMid: x.sdpMid as string | null, sdpMLineIndex: x.sdpMLineIndex as number | null });
      }
      return r.end === true ? { t: 'ice', c, end: true } : { t: 'ice', c };
    }
    default:
      return null;
  }
}

/** DTLS fingerprints (`a=fingerprint:`) of an SDP, normalised. Used to pin the peer's certificate across ICE restarts. */
export function sdpFingerprints(sdp: string): string[] {
  const out = new Set<string>();
  for (const m of sdp.matchAll(/^a=fingerprint:(\S+) (\S+)\s*$/gim)) out.add(`${m[1]!.toLowerCase()} ${m[2]!.toUpperCase()}`);
  return [...out].sort();
}

/** The first `a=ice-ufrag` of an SDP (identifies an ICE generation: a duplicate offer/answer has the same one). */
export function sdpUfrag(sdp: string): string | null {
  return /^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1] ?? null;
}
