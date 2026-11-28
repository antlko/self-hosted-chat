// Test helpers only: import deterministic P-256 private scalars (used for protocol vectors).
import { type Bytes, copy, toBase64Url } from './bytes';
import { guard } from './errors';

async function importScalar(alg: 'ECDSA' | 'ECDH', d: Uint8Array, pubRaw: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  return guard(() =>
    globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', d: toBase64Url(d), x: toBase64Url(pubRaw.subarray(1, 33)), y: toBase64Url(pubRaw.subarray(33, 65)) },
      { name: alg, namedCurve: 'P-256' },
      false,
      usages,
    ),
  );
}

export const importEcdsaPrivate = (d: Uint8Array, pubRaw: Uint8Array): Promise<CryptoKey> => importScalar('ECDSA', d, pubRaw, ['sign']);
export const importEcdhPrivate = (d: Uint8Array, pubRaw: Uint8Array): Promise<CryptoKey> => importScalar('ECDH', d, pubRaw, ['deriveBits']);

/** Export the raw private scalar of an extractable key (fixtures only). */
export async function exportScalar(key: CryptoKey): Promise<Bytes> {
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', key);
  const b = atob(jwk.d!.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (jwk.d!.length % 4)) % 4));
  return copy(Uint8Array.from(b, (c) => c.charCodeAt(0)));
}
