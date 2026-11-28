import { type Bytes, ascii, concat, copy, expectLen, u32 } from './bytes';
import { CryptoError, guard } from './errors';
import { sha256 } from './primitives';

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

export const PUB_LEN = 65;
export const SIG_LEN = 64;

export interface Identity {
  /** ECDSA P-256 private key; non-extractable unless explicitly requested (tests only). */
  privateKey: CryptoKey;
  /** Raw uncompressed public key (65 bytes). */
  publicRaw: Bytes;
}

export interface SignedPrekey {
  keyId: number;
  /** ECDH P-256 private key (non-extractable by default). */
  privateKey: CryptoKey;
  publicRaw: Bytes;
  /** Sign(IK, "spk-v1"||deviceId||keyId||SPK_pub), 64 bytes P1363. */
  signature: Bytes;
}

function checkPub(raw: unknown, what: string): asserts raw is Uint8Array {
  expectLen(raw, PUB_LEN, what);
  if (raw[0] !== 4) throw new CryptoError('MALFORMED', `${what}: not an uncompressed point`);
}

export async function generateIdentity(extractable = false): Promise<Identity> {
  return guard(async () => {
    const kp = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, extractable, ['sign', 'verify']);
    const publicRaw = new Uint8Array(await subtle().exportKey('raw', kp.publicKey));
    return { privateKey: kp.privateKey, publicRaw };
  });
}

export async function importEcdsaPublic(raw: Uint8Array): Promise<CryptoKey> {
  checkPub(raw, 'ECDSA public key');
  return guard(() => subtle().importKey('raw', copy(raw), { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']), 'MALFORMED');
}

export async function sign(privateKey: CryptoKey, data: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    const sig = new Uint8Array(await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, copy(data)));
    if (sig.length !== SIG_LEN) throw new CryptoError('INTERNAL');
    return sig;
  });
}

/** Returns false (never throws) for any malformed key, signature or data. */
export async function verify(publicRaw: Uint8Array, data: Uint8Array, sig: Uint8Array): Promise<boolean> {
  try {
    if (sig.length !== SIG_LEN) return false;
    const k = await importEcdsaPublic(publicRaw);
    return await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, k, copy(sig), copy(data));
  } catch {
    return false;
  }
}

/** fp = SHA-256("fp-v1" || IK_pub). */
export async function fingerprint(ikPub: Uint8Array): Promise<Bytes> {
  checkPub(ikPub, 'identity public key');
  return sha256(ascii('fp-v1'), ikPub);
}

function spkSigInput(deviceId: Uint8Array, keyId: number, spkPub: Uint8Array): Bytes {
  expectLen(deviceId, 16, 'deviceId');
  checkPub(spkPub, 'signed prekey');
  return concat(ascii('spk-v1'), deviceId, u32(keyId), spkPub);
}

export async function createSignedPrekey(identity: Identity, deviceId: Uint8Array, keyId: number, extractable = false): Promise<SignedPrekey> {
  return guard(async () => {
    const kp = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, extractable, ['deriveBits']);
    const publicRaw = new Uint8Array(await subtle().exportKey('raw', kp.publicKey));
    const signature = await sign(identity.privateKey, spkSigInput(deviceId, keyId, publicRaw));
    return { keyId, privateKey: kp.privateKey, publicRaw, signature };
  });
}

export async function verifySignedPrekey(ikPub: Uint8Array, deviceId: Uint8Array, keyId: number, spkPub: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    return await verify(ikPub, spkSigInput(deviceId, keyId, spkPub), signature);
  } catch {
    return false;
  }
}

