import { type Bytes, ascii, copy, wipe } from './bytes';
import { CryptoError } from './errors';

const subtle = (): SubtleCrypto => globalThis.crypto.subtle;

export const GCM_TAG = 16;

export async function sha256(...parts: Uint8Array[]): Promise<Bytes> {
  let n = 0;
  for (const p of parts) n += p.length;
  const all = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    all.set(p, o);
    o += p.length;
  }
  return new Uint8Array(await subtle().digest('SHA-256', all));
}

export async function sha512(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await subtle().digest('SHA-512', copy(data)));
}

export async function hmac(key: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const k = await subtle().importKey('raw', copy(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle().sign('HMAC', k, copy(data)));
}

export async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Bytes> {
  const k = await subtle().importKey('raw', copy(ikm), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: copy(salt), info: copy(info) }, k, length * 8));
}

export async function aesGcmEncrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, pt: Uint8Array): Promise<Bytes> {
  if (key.length !== 32 || nonce.length !== 12) throw new CryptoError('MALFORMED', 'aes key/nonce length');
  const k = await subtle().importKey('raw', copy(key), 'AES-GCM', false, ['encrypt']);
  return new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: copy(nonce), additionalData: copy(aad), tagLength: 128 }, k, copy(pt)));
}

/** Throws AUTH_FAILED on any failure; never returns partial plaintext. */
export async function aesGcmDecrypt(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ct: Uint8Array): Promise<Bytes> {
  if (key.length !== 32 || nonce.length !== 12 || ct.length < GCM_TAG) throw new CryptoError('MALFORMED', 'aes input length');
  try {
    const k = await subtle().importKey('raw', copy(key), 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: copy(nonce), additionalData: copy(aad), tagLength: 128 }, k, copy(ct)));
  } catch {
    throw new CryptoError('AUTH_FAILED');
  }
}

export async function pbkdf2(pass: Uint8Array, salt: Uint8Array, iterations: number, bytes = 32): Promise<Bytes> {
  const k = await subtle().importKey('raw', copy(pass), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: copy(salt), iterations }, k, bytes * 8));
}

/** One chain step: MK = HMAC(CK,0x01), CK' = HMAC(CK,0x02). Caller wipes ck afterwards. */
export async function chainStep(ck: Uint8Array): Promise<{ mk: Bytes; next: Bytes }> {
  return { mk: await hmac(ck, new Uint8Array([1])), next: await hmac(ck, new Uint8Array([2])) };
}

export async function msgKeyNonce(mk: Uint8Array): Promise<{ key: Bytes; nonce: Bytes }> {
  const o = await hkdf(mk, new Uint8Array(32), ascii('msg-v1'), 44);
  const key = o.slice(0, 32);
  const nonce = o.slice(32);
  wipe(o);
  return { key, nonce };
}
