import { type Bytes, ascii, concat, copy, expectLen, randomBytes, readU32, u32, wipe, enc } from './bytes';
import { CryptoError, guard } from './errors';
import { GCM_TAG, aesGcmDecrypt, aesGcmEncrypt, pbkdf2 } from './primitives';

export const PBKDF2_ITERATIONS = 600_000;
/** App-lock PIN (6 digits): a smaller secret space gets more iterations. The blob carries the count; the unwrap guard stays at PBKDF2_ITERATIONS. */
export const PIN_PBKDF2_ITERATIONS = 1_000_000;
export const MAX_PBKDF2_ITERATIONS = 10_000_000;
export const LDK_BLOB_LEN = 1 + 4 + 16 + 12 + 32 + GCM_TAG;

function passBytes(pass: string): Bytes {
  if (typeof pass !== 'string' || pass.length === 0) throw new CryptoError('MALFORMED', 'empty passphrase');
  return enc.encode(pass.normalize('NFKC')) as Bytes;
}

const aad = (iters: number, salt: Uint8Array): Bytes => concat(ascii('ldk-v1'), u32(iters), salt);

/** Blob: 0x01||iters(u32)||salt(16)||nonce(12)||AES-GCM(ldk). `salt`/`nonce` injectable for vectors. */
export async function wrapLdk(
  passphrase: string,
  ldk: Uint8Array,
  opts: { iterations?: number; salt?: Uint8Array; nonce?: Uint8Array } = {},
): Promise<Bytes> {
  return guard(async () => {
    expectLen(ldk, 32, 'LDK');
    const iterations = opts.iterations ?? PBKDF2_ITERATIONS;
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) throw new CryptoError('MALFORMED', 'iterations');
    const salt = opts.salt ?? randomBytes(16);
    const nonce = opts.nonce ?? randomBytes(12);
    expectLen(salt, 16, 'salt');
    expectLen(nonce, 12, 'nonce');
    const p = passBytes(passphrase);
    const k = await pbkdf2(p, salt, iterations);
    try {
      return concat(new Uint8Array([1]), u32(iterations), salt, nonce, await aesGcmEncrypt(k, nonce, aad(iterations, salt), ldk));
    } finally {
      wipe(p, k);
    }
  });
}

/** `minIterations` (default PBKDF2_ITERATIONS) rejects blobs downgraded below policy; tests pass a small explicit value. */
export async function unwrapLdk(passphrase: string, blob: Uint8Array, opts: { minIterations?: number } = {}): Promise<Bytes> {
  return guard(async () => {
    expectLen(blob, LDK_BLOB_LEN, 'wrapped LDK');
    if (blob[0] !== 1) throw new CryptoError('UNSUPPORTED', 'LDK blob version');
    const iterations = readU32(blob, 1);
    if (iterations < Math.max(1, opts.minIterations ?? PBKDF2_ITERATIONS) || iterations > MAX_PBKDF2_ITERATIONS) throw new CryptoError('MALFORMED', 'iterations');
    const salt = copy(blob.subarray(5, 21));
    const p = passBytes(passphrase);
    const k = await pbkdf2(p, salt, iterations);
    try {
      return await aesGcmDecrypt(k, blob.subarray(21, 33), aad(iterations, salt), blob.subarray(33));
    } finally {
      wipe(p, k);
    }
  });
}
