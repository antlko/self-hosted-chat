/**
 * Direct file transfer wire details (docs/TRANSFER.md). The signalling reuses the call relay and `CallChannel` (sealed, signed with the
 * identity key, so the DTLS fingerprint in the SDP is authenticated); the bytes travel over a WebRTC data channel between the two
 * browsers. This module is only constants and the small control-message codec of the data channel.
 */
export const XF_PREFIX = 'xf:';
export const isXferCallId = (id: string): boolean => id.startsWith(XF_PREFIX);
/**
 * Every attempt of a transfer has its own relay call id `xf:<xferId>.<attempt>`: the signalling key is derived per call id (HKDF info),
 * so a retry never reuses a (key, nonce) pair of an earlier attempt and a frame captured from an earlier attempt cannot be replayed
 * into a later one. 3 + 40 + 1 + 8 stays inside the 64 characters the relay and CallChannel allow.
 */
export const xferCallId = (xferId: string, attempt: string): string => `${XF_PREFIX}${xferId}.${attempt}`;
export function parseXferCallId(id: string): { xferId: string; attempt: string } | null {
  const m = /^xf:([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{6,16})$/.exec(id);
  return m ? { xferId: m[1]!, attempt: m[2]! } : null;
}

/** One data-channel message: 64 KiB is accepted by every browser's SCTP stack. */
export const CHUNK = 64 * 1024;
/** The sender reads the file in blocks of this size and cuts them into CHUNKs. */
export const READ_BLOCK = 1024 * 1024;
/** The sender pauses while the channel buffers more than HIGH and resumes below LOW (bufferedamountlow). */
export const HIGH_WATER = 4 * 1024 * 1024;
export const LOW_WATER = 1024 * 1024;
/** At most this many bytes may be sent but not yet written to disk by the receiver: bounds the receiver's memory and the network queue. */
export const WINDOW = 16 * 1024 * 1024;
/** The receiver tells how far it has written at least this often (bytes). */
export const ACK_EVERY = 1024 * 1024;
export const ACCEPT_RESEND_MS = 4000;
export const WAIT_OFFER_MS = 28_000;
export const CONNECT_MS = 35_000;
export const STALL_MS = 45_000;
export const FINISH_MS = 90_000;
/** Concurrent transfers per side (a phone should not run ten disk writers). */
export const MAX_ACTIVE = 3;

export type Ctl =
  | { t: 'start'; size: number }
  | { t: 'end'; size: number }
  | { t: 'ack'; n: number }
  | { t: 'fin' }
  | { t: 'cancel' }
  | { t: 'err'; c: 'disk' | 'size' };

export const encodeCtl = (c: Ctl): string => JSON.stringify(c);

const isNat = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** Strict: unknown shapes are null (the peer is not trusted to send anything but these). */
export function decodeCtl(s: string): Ctl | null {
  if (s.length > 200) return null;
  let o: unknown;
  try {
    o = JSON.parse(s);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const r = o as Record<string, unknown>;
  switch (r.t) {
    case 'start':
    case 'end':
      return isNat(r.size) ? { t: r.t, size: r.size } : null;
    case 'ack':
      return isNat(r.n) ? { t: 'ack', n: r.n } : null;
    case 'fin':
    case 'cancel':
      return { t: r.t };
    case 'err':
      return r.c === 'disk' || r.c === 'size' ? { t: 'err', c: r.c } : null;
    default:
      return null;
  }
}
