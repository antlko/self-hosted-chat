import { type Bytes, ascii, concat, copy, enc, expectLen, randomBytes, wipe } from './bytes';
import { CryptoError, guard } from './errors';
import { GCM_TAG, aesGcmDecrypt, aesGcmEncrypt, hkdf } from './primitives';

/** Blob: 0x02 || nonce(12) || AES-GCM(k, LDK) = 61 bytes. See docs/PROTOCOL.md (passkey wrap of the LDK). */
export const LDK_PRF_BLOB_LEN = 1 + 12 + 32 + GCM_TAG;
const INFO = ascii('ldk-prf-v1');
const ZERO_SALT = new Uint8Array(32);

export interface LdkPrfBinding {
  credId: Uint8Array;
  rpId: string;
  /** The PRF eval.first input (32 random bytes). */
  salt: Uint8Array;
}

function aad(b: LdkPrfBinding): Bytes {
  if (b.credId.length < 1 || b.credId.length > 0xffff) throw new CryptoError('MALFORMED', 'credId length');
  const len = new Uint8Array([b.credId.length >>> 8, b.credId.length & 0xff]);
  return concat(INFO, len, b.credId, enc.encode(b.rpId), b.salt);
}

async function key(prf: Uint8Array): Promise<Bytes> {
  expectLen(prf, 32, 'PRF output');
  return hkdf(prf, ZERO_SALT, INFO, 32);
}

/** `nonce` injectable for vectors only. */
export async function wrapLdkPrf(prf: Uint8Array, ldk: Uint8Array, opts: LdkPrfBinding & { nonce?: Uint8Array }): Promise<Bytes> {
  return guard(async () => {
    expectLen(ldk, 32, 'LDK');
    expectLen(opts.salt, 32, 'salt');
    const nonce = opts.nonce ?? randomBytes(12);
    expectLen(nonce, 12, 'nonce');
    const k = await key(prf);
    try {
      return concat(new Uint8Array([2]), nonce, await aesGcmEncrypt(k, nonce, aad(opts), ldk));
    } finally {
      wipe(k);
    }
  });
}

export async function unwrapLdkPrf(prf: Uint8Array, rec: LdkPrfBinding & { blob: Uint8Array }): Promise<Bytes> {
  return guard(async () => {
    expectLen(rec.blob, LDK_PRF_BLOB_LEN, 'passkey blob');
    expectLen(rec.salt, 32, 'salt');
    if (rec.blob[0] !== 2) throw new CryptoError('UNSUPPORTED', 'passkey blob version');
    const k = await key(prf);
    try {
      return await aesGcmDecrypt(k, copy(rec.blob.subarray(1, 13)), aad(rec), copy(rec.blob.subarray(13)));
    } finally {
      wipe(k);
    }
  });
}
