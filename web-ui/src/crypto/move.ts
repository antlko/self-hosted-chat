/**
 * QR move (docs/PROTOCOL.md section 16). Pure: no I/O, no storage, nothing here logs or persists a secret.
 *
 *   QR      = <origin>/m# + base64url(0x01 || rid(16) || E_new_pub(65))
 *   ss      = ECDH(P-256)(E_old, E_new)  (x coordinate, 32 bytes)
 *   K_ans   = HKDF(ss, salt = rid, "move-ans-v1")      K_pkg = HKDF(ss, salt = rid, "move-pkg-v1")
 *   SAS     = u32 BE of the first 4 bytes of HKDF(ss, salt = rid, "move-sas-v1"), mod 10^6, 6 digits
 *   answer  = iv(12) || AES-GCM(K_ans, aad = "move-ans-v1" || rid, newDeviceId(16) || IK_new(65) || spkKeyId(u32) || spkPub(65) || spkSig(64))
 *   package = iv(12) || AES-GCM(K_pkg, aad = "move-pkg-v1" || rid, container)
 *   link    = 0x01 || 0x01 (move) || userId(16) || oldDeviceId(16) || newDeviceId(16) || IK_new(65) || ts(u64 BE ms)     (123 bytes)
 */
import { type Bytes, ascii, concat, copy, expectLen, fromBase64Url, randomBytes, readU32, toBase64Url, u32, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { LINK_LEN } from './continuity';
import { PUB_LEN, SIG_LEN } from './identity';
import { aesGcmDecrypt, aesGcmEncrypt, hkdf } from './primitives';

export const QR_VERSION = 1;
export const RID_LEN = 16;
export const QR_PAYLOAD_LEN = 1 + RID_LEN + PUB_LEN; // 82
/** Plain answer: newDeviceId(16) || IK_new(65) || spkKeyId(4) || spkPub(65) || spkSig(64). */
export const ANSWER_PLAIN_LEN = 16 + PUB_LEN + 4 + PUB_LEN + SIG_LEN;
export const MAX_ANSWER = 512;
/** The server accepts up to 8 MiB; the old device keeps its container below this (margin for the iv + tag + base64 body). */
export const MAX_PACKAGE_PLAIN = 7 * 1024 * 1024;

const L_ANS = ascii('move-ans-v1');
const L_PKG = ascii('move-pkg-v1');
const L_SAS = ascii('move-sas-v1');
const L_CONT = ascii('cont-v1');
const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

// ---- QR ------------------------------------------------------------------------------------------

export interface MoveQr {
  origin: string;
  rid: Bytes;
  ePub: Bytes;
}

export function encodeQr(origin: string, rid: Uint8Array, ePub: Uint8Array): string {
  expectLen(rid, RID_LEN, 'rid');
  expectLen(ePub, PUB_LEN, 'E_new public key');
  return `${origin}/m#${toBase64Url(concat(Uint8Array.of(QR_VERSION), rid, ePub))}`;
}

/** Imports an ECDH public key; throws CryptoError MALFORMED for anything that is not a point on P-256 in uncompressed form. */
export async function importEcdhPublic(raw: Uint8Array): Promise<CryptoKey> {
  expectLen(raw, PUB_LEN, 'ECDH public key');
  if (raw[0] !== 4) throw new CryptoError('MALFORMED', 'not an uncompressed point');
  return guard(() => subtle().importKey('raw', copy(raw), { name: 'ECDH', namedCurve: 'P-256' }, true, []), 'MALFORMED');
}

/** Strict parse of a scanned or pasted link. null for anything else (wrong path, version, length, or a point that is not on the curve). Never throws. */
export async function decodeQr(text: string): Promise<MoveQr | null> {
  try {
    const s = String(text).trim();
    const at = s.indexOf('#');
    if (at < 0) return null;
    const m = /^(https?:\/\/[^/?#\s]+)\/m\/?$/.exec(s.slice(0, at));
    if (!m) return null;
    const raw = fromBase64Url(s.slice(at + 1));
    if (raw.length !== QR_PAYLOAD_LEN || raw[0] !== QR_VERSION) return null;
    const ePub = raw.slice(1 + RID_LEN);
    await importEcdhPublic(ePub);
    return { origin: m[1]!, rid: raw.slice(1, 1 + RID_LEN), ePub };
  } catch {
    return null;
  }
}

// ---- key agreement ---------------------------------------------------------------------------------

export interface EphemeralKey {
  /** Non-extractable ECDH key: it can only derive. */
  privateKey: CryptoKey;
  publicRaw: Bytes;
}

export async function generateEphemeral(): Promise<EphemeralKey> {
  return guard(async () => {
    const kp = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return { privateKey: kp.privateKey, publicRaw: new Uint8Array(await subtle().exportKey('raw', kp.publicKey)) };
  });
}

export interface MoveKeys {
  kAns: Bytes;
  kPkg: Bytes;
  /** 6 digits, zero-padded, no separator */
  sas: string;
}

/** `sas` digits from the 4 bytes (exported for the vector test). */
export function sasDigits(four: Uint8Array): string {
  expectLen(four, 4, 'sas bytes');
  return String(readU32(four, 0) % 1_000_000).padStart(6, '0');
}

/** "123456" -> "123 456" (display). */
export const formatSas = (sas: string): string => `${sas.slice(0, 3)} ${sas.slice(3)}`;

export async function deriveFromSecret(ss: Uint8Array, rid: Uint8Array): Promise<MoveKeys> {
  expectLen(ss, 32, 'shared secret');
  expectLen(rid, RID_LEN, 'rid');
  const sas4 = await hkdf(ss, rid, L_SAS, 4);
  return { kAns: await hkdf(ss, rid, L_ANS, 32), kPkg: await hkdf(ss, rid, L_PKG, 32), sas: sasDigits(sas4) };
}

/** ECDH with our non-extractable ephemeral key and the peer's public point, then the key schedule. */
export async function deriveMoveKeys(own: CryptoKey, peerPub: Uint8Array, rid: Uint8Array): Promise<MoveKeys> {
  const peer = await importEcdhPublic(peerPub);
  const ss = await guard(async () => new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: peer }, own, 256)), 'MALFORMED');
  try {
    return await deriveFromSecret(ss, rid);
  } finally {
    wipe(ss);
  }
}

// ---- answer ---------------------------------------------------------------------------------------

export interface MoveAnswer {
  deviceId: Bytes;
  identityPub: Bytes;
  spkKeyId: number;
  spkPub: Bytes;
  spkSig: Bytes;
}

const ansAad = (rid: Uint8Array): Bytes => concat(L_ANS, rid);
const pkgAad = (rid: Uint8Array): Bytes => concat(L_PKG, rid);

/** `iv` is injectable for test vectors only. */
export async function sealAnswer(kAns: Uint8Array, rid: Uint8Array, a: MoveAnswer, iv: Uint8Array = randomBytes(12)): Promise<Bytes> {
  expectLen(rid, RID_LEN, 'rid');
  expectLen(a.deviceId, 16, 'deviceId');
  expectLen(a.identityPub, PUB_LEN, 'IK_new');
  expectLen(a.spkPub, PUB_LEN, 'SPK');
  expectLen(a.spkSig, SIG_LEN, 'SPK signature');
  const plain = concat(a.deviceId, a.identityPub, u32(a.spkKeyId), a.spkPub, a.spkSig);
  try {
    return concat(iv, await aesGcmEncrypt(kAns, iv, ansAad(rid), plain));
  } finally {
    wipe(plain);
  }
}

/** AUTH_FAILED for any other key, rid or damage; MALFORMED for a length that is not exactly the layout. */
export async function openAnswer(kAns: Uint8Array, rid: Uint8Array, blob: Uint8Array): Promise<MoveAnswer> {
  expectLen(rid, RID_LEN, 'rid');
  if (blob.length !== 12 + ANSWER_PLAIN_LEN + 16 || blob.length > MAX_ANSWER) throw new CryptoError('MALFORMED', 'answer length');
  const p = await aesGcmDecrypt(kAns, blob.slice(0, 12), ansAad(rid), blob.slice(12));
  return {
    deviceId: p.slice(0, 16),
    identityPub: p.slice(16, 16 + PUB_LEN),
    spkKeyId: readU32(p, 16 + PUB_LEN),
    spkPub: p.slice(20 + PUB_LEN, 20 + 2 * PUB_LEN),
    spkSig: p.slice(20 + 2 * PUB_LEN),
  };
}

// ---- package envelope --------------------------------------------------------------------------------

export async function sealPackage(kPkg: Uint8Array, rid: Uint8Array, plain: Uint8Array, iv: Uint8Array = randomBytes(12)): Promise<Bytes> {
  expectLen(rid, RID_LEN, 'rid');
  return concat(iv, await aesGcmEncrypt(kPkg, iv, pkgAad(rid), plain));
}

export async function openPackage(kPkg: Uint8Array, rid: Uint8Array, blob: Uint8Array): Promise<Bytes> {
  expectLen(rid, RID_LEN, 'rid');
  if (blob.length < 12 + 16) throw new CryptoError('MALFORMED', 'package length');
  return aesGcmDecrypt(kPkg, blob.slice(0, 12), pkgAad(rid), blob.slice(12));
}

// ---- the continuity link (kind move) ---------------------------------------------------------------------

function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0) throw new CryptoError('MALFORMED', 'timestamp');
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), false);
  return b;
}

export function buildMoveLinkBytes(o: { userId: Uint8Array; oldDeviceId: Uint8Array; newDeviceId: Uint8Array; ikNew: Uint8Array; ts: number }): Bytes {
  expectLen(o.userId, 16, 'userId');
  expectLen(o.oldDeviceId, 16, 'oldDeviceId');
  expectLen(o.newDeviceId, 16, 'newDeviceId');
  expectLen(o.ikNew, PUB_LEN, 'IK_new');
  const link = concat(Uint8Array.of(1, 1), o.userId, o.oldDeviceId, o.newDeviceId, o.ikNew, u64be(o.ts));
  if (link.length !== LINK_LEN) throw new CryptoError('INTERNAL');
  return link;
}

/** What the old identity key signs: "cont-v1" || link. */
export const moveLinkSigInput = (link: Uint8Array): Bytes => concat(L_CONT, link);
