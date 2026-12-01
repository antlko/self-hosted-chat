/**
 * Continuity links (docs/PROTOCOL.md section 14): a chain of statements, each signed by the previous key (or by a recovery key
 * attested by a device on the chain), that an account continues on a new device and identity key. Pure: no I/O.
 * A chain that fails ANY rule is just "not proven": callers fall back to the ordinary blocking key-change flow.
 */
import { type Bytes, ascii, concat, ctEqual, fromBase64Url, toHex } from './bytes';
import { SIG_LEN, verify } from './identity';

export const LINK_LEN = 123;
export const RKA_LEN = 106;
export const MAX_LINKS = 8;
/** A link stamped further ahead than this is not believed. */
export const MAX_FUTURE_MS = 10 * 60_000;

const KIND_MOVE = 1;
const KIND_RECOVERY = 2;
const LINK_LABEL = ascii('cont-v1');
const RKA_LABEL = ascii('rk-v1');

/** One link as the server publishes it (unpadded base64url strings). */
export interface WireLinkLike {
  kind: string;
  link: string;
  sig: string;
  rka?: string;
  rkaSig?: string;
}

export type LinkKind = 'move' | 'recovery';

export interface ParsedLink {
  kind: LinkKind;
  userId: Bytes;
  oldDeviceId: Bytes;
  newDeviceId: Bytes;
  ikNew: Bytes;
  ts: number;
}

/** Strict parse of the 123-byte link; null for any other length, version or kind byte. */
export function parseLink(b: Uint8Array): ParsedLink | null {
  if (!(b instanceof Uint8Array) || b.length !== LINK_LEN || b[0] !== 1) return null;
  const k = b[1];
  if (k !== KIND_MOVE && k !== KIND_RECOVERY) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ts = dv.getBigUint64(115, false);
  if (ts > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    kind: k === KIND_MOVE ? 'move' : 'recovery',
    userId: b.slice(2, 18),
    oldDeviceId: b.slice(18, 34),
    newDeviceId: b.slice(34, 50),
    ikNew: b.slice(50, 115),
    ts: Number(ts),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function uuidBytes(s: string): Bytes | null {
  if (typeof s !== 'string' || !UUID_RE.test(s)) return null;
  const h = s.replace(/-/g, '');
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function b64(s: unknown): Bytes | null {
  if (typeof s !== 'string') return null;
  try {
    return fromBase64Url(s);
  } catch {
    return null;
  }
}

export interface VerifyInput {
  userId: string;
  pinnedDeviceId: string;
  pinnedIdentityPub: Uint8Array;
  announced: { deviceId: string; identityPub: Uint8Array };
  links: readonly WireLinkLike[];
  /** ts of the last link we accepted for this user (0 / undefined: none). */
  lastLinkTs?: number;
  now: number;
}

export type VerifyResult = { ok: true; kinds: LinkKind[]; lastTs: number } | { ok: false; reason: string };

const fail = (reason: string): VerifyResult => ({ ok: false, reason });

/** Verify that `links` lead from the pinned key to the announced key. Never throws. */
export async function verifyLinkChain(inp: VerifyInput): Promise<VerifyResult> {
  try {
    return await run(inp);
  } catch {
    return fail('error');
  }
}

async function run(inp: VerifyInput): Promise<VerifyResult> {
  const { links, now } = inp;
  if (!Array.isArray(links) || links.length === 0) return fail('no-links');
  if (links.length > MAX_LINKS) return fail('too-many-links');
  const userId = uuidBytes(inp.userId);
  const pinnedDev = uuidBytes(inp.pinnedDeviceId);
  const annDev = uuidBytes(inp.announced.deviceId);
  if (!userId || !pinnedDev || !annDev) return fail('bad-input');
  // Keys known so far on this chain, by device id: the pinned one, then every IK_new in order.
  const known = new Map<string, Uint8Array>([[toHex(pinnedDev), inp.pinnedIdentityPub]]);
  let curDev: Bytes = pinnedDev;
  let curKey: Uint8Array = inp.pinnedIdentityPub;
  let prevTs = inp.lastLinkTs ?? 0;
  const kinds: LinkKind[] = [];
  for (const w of links) {
    if (!w || typeof w !== 'object') return fail('malformed-link');
    const raw = b64(w.link);
    if (!raw || raw.length !== LINK_LEN) return fail('malformed-link');
    const sig = b64(w.sig);
    if (!sig || sig.length !== SIG_LEN) return fail('malformed-sig');
    const l = parseLink(raw);
    if (!l) return fail('bad-version-or-kind');
    if (l.kind !== w.kind) return fail('kind-mismatch');
    if (!ctEqual(l.userId, userId)) return fail('user-mismatch');
    if (!ctEqual(l.oldDeviceId, curDev)) return fail(kinds.length === 0 ? 'start-mismatch' : 'broken-continuity');
    if (l.ts <= prevTs) return fail(kinds.length === 0 ? 'ts-not-after-last' : 'ts-not-increasing');
    if (l.ts > now + MAX_FUTURE_MS) return fail('ts-future');
    const signed = concat(LINK_LABEL, raw);
    if (l.kind === 'move') {
      if (!(await verify(curKey, signed, sig))) return fail('bad-signature');
    } else {
      const rka = b64(w.rka);
      if (!rka) return fail('rka-missing');
      if (rka.length !== RKA_LEN || rka[0] !== 1) return fail('malformed-rka');
      const rkaSig = b64(w.rkaSig);
      if (!rkaSig || rkaSig.length !== SIG_LEN) return fail('malformed-sig');
      if (!ctEqual(rka.subarray(1, 17), userId)) return fail('rka-user-mismatch');
      const attester = known.get(toHex(rka.subarray(17, 33)));
      if (!attester) return fail('rka-unknown-device');
      if (!(await verify(attester, concat(RKA_LABEL, rka), rkaSig))) return fail('rka-bad-signature');
      if (!(await verify(rka.slice(33, 98), signed, sig))) return fail('bad-signature');
    }
    kinds.push(l.kind);
    known.set(toHex(l.newDeviceId), l.ikNew);
    curDev = l.newDeviceId;
    curKey = l.ikNew;
    prevTs = l.ts;
  }
  if (!ctEqual(curDev, annDev) || !ctEqual(curKey, inp.announced.identityPub)) return fail('end-mismatch');
  return { ok: true, kinds, lastTs: prevTs };
}

/**
 * The part of a published chain that starts at the device we have pinned: a peer that already adopted the first move of a longer
 * chain verifies from there. Unchanged when no link starts at that device (the verifier then rejects it).
 */
export function chainFrom(links: readonly WireLinkLike[], pinnedDeviceId: string): readonly WireLinkLike[] {
  const dev = uuidBytes(pinnedDeviceId);
  if (!dev) return links;
  for (let i = 0; i < links.length; i++) {
    const raw = b64(links[i]?.link);
    const l = raw ? parseLink(raw) : null;
    if (l && ctEqual(l.oldDeviceId, dev)) return links.slice(i);
  }
  return links;
}
