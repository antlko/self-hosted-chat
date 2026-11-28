import { type Bytes, ascii, concat, expectLen, u32 } from './bytes';
import { CryptoError, guard } from './errors';
import { GCM_TAG, aesGcmDecrypt, aesGcmEncrypt } from './primitives';

export const CHUNK_SIZE = 64 * 1024;
export const CHUNK_CT_SIZE = CHUNK_SIZE + GCM_TAG;
/** Hard cap so a hostile size cannot exhaust memory in the buffer helpers (2^32 chunks is the protocol limit). */
export const MAX_MEDIA_BYTES = 512 * 1024 * 1024;

function params(key: Uint8Array, prefix: Uint8Array, i: number, final: boolean): { nonce: Bytes; aad: Bytes } {
  expectLen(key, 32, 'media key');
  expectLen(prefix, 8, 'nonce prefix');
  return { nonce: concat(prefix, u32(i)), aad: concat(ascii('media-v1'), u32(i), new Uint8Array([final ? 1 : 0])) };
}

/** Encrypt chunk i. Non-final chunks must be exactly 64 KiB; the final chunk 0..64 KiB. */
export async function encryptChunk(key: Uint8Array, prefix: Uint8Array, i: number, final: boolean, plain: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    if (plain.length > CHUNK_SIZE || (!final && plain.length !== CHUNK_SIZE)) throw new CryptoError('MALFORMED', 'chunk size');
    const { nonce, aad } = params(key, prefix, i, final);
    return aesGcmEncrypt(key, nonce, aad, plain);
  });
}

export async function decryptChunk(key: Uint8Array, prefix: Uint8Array, i: number, final: boolean, ct: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    if (ct.length < GCM_TAG || ct.length > CHUNK_CT_SIZE) throw new CryptoError('MALFORMED', 'chunk ciphertext size');
    if (!final && ct.length !== CHUNK_CT_SIZE) throw new CryptoError('MALFORMED', 'non-final chunk must be 64 KiB');
    const { nonce, aad } = params(key, prefix, i, final);
    return aesGcmDecrypt(key, nonce, aad, ct);
  });
}

/** Encrypt a whole buffer: concatenated chunk ciphertexts. Empty input -> one empty final chunk. */
export async function encryptMedia(key: Uint8Array, prefix: Uint8Array, data: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    if (data.length > MAX_MEDIA_BYTES) throw new CryptoError('MALFORMED', 'media too large');
    const n = data.length > 0 && data.length % CHUNK_SIZE === 0 ? data.length / CHUNK_SIZE : Math.floor(data.length / CHUNK_SIZE) + 1;
    const out: Uint8Array[] = [];
    for (let i = 0; i < n; i++) out.push(await encryptChunk(key, prefix, i, i === n - 1, data.subarray(i * CHUNK_SIZE, Math.min((i + 1) * CHUNK_SIZE, data.length))));
    return concat(...out);
  });
}

/** Decrypt concatenated chunks; any tamper/truncation/reorder rejects the whole file (no partial output). */
export async function decryptMedia(key: Uint8Array, prefix: Uint8Array, ct: Uint8Array): Promise<Bytes> {
  return guard(async () => {
    if (ct.length < GCM_TAG || ct.length > MAX_MEDIA_BYTES + (MAX_MEDIA_BYTES / CHUNK_SIZE + 1) * GCM_TAG) throw new CryptoError('MALFORMED', 'media ciphertext size');
    const n = Math.ceil(ct.length / CHUNK_CT_SIZE);
    const out: Uint8Array[] = [];
    for (let i = 0; i < n; i++) {
      const piece = ct.subarray(i * CHUNK_CT_SIZE, Math.min((i + 1) * CHUNK_CT_SIZE, ct.length));
      const final = i === n - 1;
      if (!final && piece.length !== CHUNK_CT_SIZE) throw new CryptoError('MALFORMED', 'chunk size');
      out.push(await decryptChunk(key, prefix, i, final, piece));
    }
    return concat(...out);
  });
}
