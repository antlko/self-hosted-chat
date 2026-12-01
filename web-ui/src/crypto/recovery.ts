/**
 * Recovery code (docs/PROTOCOL.md section 15). Pure: no I/O, no storage. Nothing here is ever logged or persisted by this module.
 *
 *   code    = 32 Crockford base32 chars of secret(16) || SHA-256("rc-v1" || secret)[0..4]       (20 bytes = 160 bits)
 *   wrapKey = HKDF-SHA-256(secret, salt = "", info = "rec-wrap-v1") [32]
 *   locator = HKDF-SHA-256(secret, salt = "", info = "rec-loc-v1")  [32]      (the server stores only SHA-256(locator))
 *   blob    = iv(12) || AES-256-GCM(wrapKey, iv, aad = "rec-v1" || userId(16 raw), RK pkcs8)
 *   rka     = 0x01 || userId(16) || deviceId(16) || RK_pub(65) || ts(u64 BE ms)               (106 bytes)
 *   rkaSig  = Sign(device IK, "rk-v1" || rka)
 */
import { type Bytes, ascii, concat, copy, ctEqual, expectLen, randomBytes, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { SIG_LEN, sign } from './identity';
import { LINK_LEN } from './continuity';
import { aesGcmDecrypt, aesGcmEncrypt, hkdf, sha256 } from './primitives';

export const SECRET_LEN = 16;
export const CHECK_LEN = 4;
export const CODE_CHARS = 32;
export const CODE_GROUPS = 8;
export const MAX_BLOB = 512;
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const L_CHECK = ascii('rc-v1');
const L_WRAP = ascii('rec-wrap-v1');
const L_LOC = ascii('rec-loc-v1');
const L_AAD = ascii('rec-v1');
const L_RKA = ascii('rk-v1');
const L_CONT = ascii('cont-v1');
const L_RECOVER = ascii('recover-v1');

// ---- code codec ----------------------------------------------------------------------------------

export function encodeBase32(b: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/** Strict: the input must already be canonical upper-case alphabet characters; null otherwise. */
export function decodeBase32(s: string): Bytes | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 255);
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  return Uint8Array.from(out);
}

const SEPARATORS = /[\s\-‐-―−]/g; // whitespace (no-break space included) and every dash a paste can bring
/** Canonical form: separators dropped, upper-case, Crockford aliases applied (O -> 0, I and L -> 1). */
export function normalizeCode(raw: string): string {
  return raw.replace(SEPARATORS, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** 8 groups of 4, separated by a single space: how the code is shown and typed. */
export function formatCode(canonical: string): string {
  return (canonical.match(/.{1,4}/g) ?? []).join(' ');
}

/** What a text field shows while the user types or pastes: separators removed, upper-case, at most 32 characters, grouped by 4. */
export function formatTyping(raw: string): string {
  const s = raw.replace(SEPARATORS, '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_CHARS);
  return formatCode(s);
}

async function checksum(secret: Uint8Array): Promise<Bytes> {
  return (await sha256(L_CHECK, secret)).slice(0, CHECK_LEN);
}

/** The 32-character canonical code (no separators) for a 16-byte secret. */
export async function encodeCode(secret: Uint8Array): Promise<string> {
  expectLen(secret, SECRET_LEN, 'recovery secret');
  return encodeBase32(concat(secret, await checksum(secret)));
}

export type CodeProblem =
  | { reason: 'empty' }
  | { reason: 'length'; got: number }
  /** `at` = 1-based position in the normalised code */
  | { reason: 'chars'; at: number }
  | { reason: 'checksum' };

export type DecodedCode = { ok: true; secret: Bytes } | ({ ok: false } & CodeProblem);

/** Offline validation of what the user typed. Never throws. */
export async function decodeCode(input: string): Promise<DecodedCode> {
  const s = normalizeCode(typeof input === 'string' ? input : '');
  if (!s) return { ok: false, reason: 'empty' };
  for (let i = 0; i < s.length; i++) if (!ALPHABET.includes(s[i]!)) return { ok: false, reason: 'chars', at: i + 1 };
  if (s.length !== CODE_CHARS) return { ok: false, reason: 'length', got: s.length };
  const raw = decodeBase32(s);
  if (!raw || raw.length !== SECRET_LEN + CHECK_LEN) return { ok: false, reason: 'chars', at: 1 };
  const secret = raw.slice(0, SECRET_LEN);
  if (!ctEqual(raw.slice(SECRET_LEN), await checksum(secret))) return { ok: false, reason: 'checksum' };
  return { ok: true, secret };
}

export function generateSecret(): Bytes {
  return randomBytes(SECRET_LEN);
}

// ---- keys, blob ----------------------------------------------------------------------------------

export interface RecoveryKeys {
  wrapKey: Bytes;
  locator: Bytes;
}

export async function deriveKeys(secret: Uint8Array): Promise<RecoveryKeys> {
  expectLen(secret, SECRET_LEN, 'recovery secret');
  const empty = new Uint8Array(0);
  return { wrapKey: await hkdf(secret, empty, L_WRAP, 32), locator: await hkdf(secret, empty, L_LOC, 32) };
}

const aad = (userId: Uint8Array): Bytes => concat(L_AAD, userId);

/** `iv` is injectable for test vectors only. */
export async function sealRecoveryBlob(wrapKey: Uint8Array, userId: Uint8Array, rkPkcs8: Uint8Array, iv: Uint8Array = randomBytes(12)): Promise<Bytes> {
  expectLen(userId, 16, 'userId');
  const blob = concat(iv, await aesGcmEncrypt(wrapKey, iv, aad(userId), rkPkcs8));
  if (blob.length > MAX_BLOB) throw new CryptoError('MALFORMED', 'recovery blob too large');
  return blob;
}

/** AUTH_FAILED for a wrong secret, a blob of another user (the AAD binds the userId) or any damage. */
export async function openRecoveryBlob(wrapKey: Uint8Array, userId: Uint8Array, blob: Uint8Array): Promise<Bytes> {
  expectLen(userId, 16, 'userId');
  if (blob.length < 12 + 16 || blob.length > MAX_BLOB) throw new CryptoError('MALFORMED', 'recovery blob length');
  return aesGcmDecrypt(wrapKey, blob.slice(0, 12), aad(userId), blob.slice(12));
}

// ---- creation on the (old) device --------------------------------------------------------------------

export interface RecoveryMaterial {
  /** 32 canonical characters; show it with `formatCode`. Never store or log it. */
  code: string;
  locator: Bytes;
  rkPub: Bytes;
  rka: Bytes;
  rkaSig: Bytes;
  blob: Bytes;
}

function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0) throw new CryptoError('MALFORMED', 'timestamp');
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), false);
  return b;
}

/** The 106-byte recovery-key attestation (exported for tests and the vectors). */
export function buildRka(userId: Uint8Array, deviceId: Uint8Array, rkPub: Uint8Array, ts: number): Bytes {
  expectLen(userId, 16, 'userId');
  expectLen(deviceId, 16, 'deviceId');
  expectLen(rkPub, 65, 'RK public key');
  return concat(Uint8Array.of(1), userId, deviceId, rkPub, u64be(ts));
}

/**
 * Creates a recovery code: a fresh ECDSA RK (extractable ONLY so its pkcs8 can be sealed once; the private key object and the bytes are
 * dropped before returning), a random secret, the attestation signed by this device's identity key.
 * `opts.secret` / `opts.iv` are for test vectors only.
 */
export async function makeRecovery(
  identityKey: CryptoKey,
  userId: Uint8Array,
  deviceId: Uint8Array,
  opts: { now?: number; secret?: Uint8Array; iv?: Uint8Array } = {},
): Promise<RecoveryMaterial> {
  return guard(async () => {
    const secret = opts.secret ?? generateSecret();
    const ownSecret = !opts.secret;
    const code = await encodeCode(secret);
    const { wrapKey, locator } = await deriveKeys(secret);
    let pkcs8: Bytes | undefined;
    try {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const rkPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
      pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
      const blob = await sealRecoveryBlob(wrapKey, userId, pkcs8, opts.iv);
      const rka = buildRka(userId, deviceId, rkPub, opts.now ?? Date.now());
      const rkaSig = await sign(identityKey, concat(L_RKA, rka));
      return { code, locator, rkPub, rka, rkaSig, blob } as RecoveryMaterial;
    } finally {
      wipe(pkcs8, ownSecret ? (secret as Bytes) : undefined, wrapKey);
    }
  });
}

// ---- use on the NEW device ------------------------------------------------------------------------------

export interface RecoveryLink {
  /** kind 0x02, 123 bytes (section 14) */
  link: Bytes;
  /** Sign(RK, "cont-v1" || link) */
  linkSig: Bytes;
  /** Sign(RK, "recover-v1" || Origin || nonce) */
  recoverySig: Bytes;
}

/** Imports the opened RK pkcs8 as a NON-extractable signing key (the only form in which it is ever used). */
export async function importRecoveryKey(pkcs8: Uint8Array): Promise<CryptoKey> {
  return guard(() => crypto.subtle.importKey('pkcs8', copy(pkcs8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), 'MALFORMED');
}

export function recoverySigInput(origin: string, nonce: Uint8Array): Bytes {
  return concat(L_RECOVER, ascii(origin), nonce);
}

/** The 123-byte kind-0x02 link repeating the request: this account, the old active device, the new device and its identity key. */
export function buildRecoveryLinkBytes(o: { userId: Uint8Array; oldDeviceId: Uint8Array; newDeviceId: Uint8Array; ikNew: Uint8Array; ts: number }): Bytes {
  expectLen(o.userId, 16, 'userId');
  expectLen(o.oldDeviceId, 16, 'oldDeviceId');
  expectLen(o.newDeviceId, 16, 'newDeviceId');
  expectLen(o.ikNew, 65, 'IK_new');
  return concat(Uint8Array.of(1, 2), o.userId, o.oldDeviceId, o.newDeviceId, o.ikNew, u64be(o.ts));
}

/** Signs the link and the single-use server challenge with RK. */
export async function buildRecoveryLink(
  rk: CryptoKey,
  o: { userId: Uint8Array; oldDeviceId: Uint8Array; newDeviceId: Uint8Array; ikNew: Uint8Array; ts: number; origin: string; nonce: Uint8Array },
): Promise<RecoveryLink> {
  const link = buildRecoveryLinkBytes(o);
  const linkSig = await sign(rk, concat(L_CONT, link));
  const recoverySig = await sign(rk, recoverySigInput(o.origin, o.nonce));
  if (link.length !== LINK_LEN || linkSig.length !== SIG_LEN) throw new CryptoError('INTERNAL');
  return { link, linkSig, recoverySig };
}
