/** Plaintext payloads of the sealed `call` relay frames (see crypto/calls.ts for the envelope). */
export interface IceCand {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}
export type Signal =
  | { t: 'accept' }
  | { t: 'decline' }
  | { t: 'busy' }
  | { t: 'hangup' }
  | { t: 'restart' }
  /** First frame of a call: wakes an offline callee's push (the server only sees relay frames, never message kinds). Ignored on receipt. */
  | { t: 'ring' }
  | { t: 'offer'; sdp: string }
  | { t: 'answer'; sdp: string }
  | { t: 'ice'; c: IceCand[] };

const MAX_SDP = 20_000;
const MAX_ICE = 32;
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
    case 'decline':
    case 'busy':
    case 'hangup':
    case 'restart':
    case 'ring':
      return { t: r.t };
    case 'offer':
    case 'answer':
      return typeof r.sdp === 'string' && r.sdp.length > 0 && r.sdp.length <= MAX_SDP ? { t: r.t, sdp: r.sdp } : null;
    case 'ice': {
      if (!Array.isArray(r.c) || r.c.length > MAX_ICE) return null;
      const c: IceCand[] = [];
      for (const x of r.c as Record<string, unknown>[]) {
        if (typeof x?.candidate !== 'string' || x.candidate.length > 600) return null;
        if (x.sdpMid !== null && typeof x.sdpMid !== 'string') return null;
        if (x.sdpMLineIndex !== null && typeof x.sdpMLineIndex !== 'number') return null;
        c.push({ candidate: x.candidate, sdpMid: x.sdpMid as string | null, sdpMLineIndex: x.sdpMLineIndex as number | null });
      }
      return { t: 'ice', c };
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
