/** AES-256-GCM sealing of index blobs. The key is a non-extractable CryptoKey handed to the worker; AAD binds a blob to its slot. */
export interface Sealer {
  seal(aad: string, plain: Uint8Array): Promise<Uint8Array>;
  open(aad: string, blob: Uint8Array): Promise<Uint8Array>;
}

export class IndexError extends Error {
  constructor(
    readonly code: 'LOCKED' | 'CORRUPT' | 'WRONG_KEY' | 'CLOSED' | 'STALE' | 'QUOTA',
    message?: string,
  ) {
    super(message ?? code);
  }
}

const te = new TextEncoder();

export function webCryptoSealer(key: CryptoKey, subtle: SubtleCrypto = crypto.subtle): Sealer {
  return {
    async seal(aad, plain) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode('search-v1|' + aad) as BufferSource }, key, plain as BufferSource));
      const out = new Uint8Array(13 + ct.length);
      out[0] = 1;
      out.set(iv, 1);
      out.set(ct, 13);
      return out;
    },
    async open(aad, blob) {
      if (blob.length < 29 || blob[0] !== 1) throw new IndexError('CORRUPT', 'sealed blob');
      try {
        return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: blob.subarray(1, 13) as BufferSource, additionalData: te.encode('search-v1|' + aad) }, key, blob.subarray(13) as BufferSource));
      } catch {
        throw new IndexError('WRONG_KEY', 'index blob does not authenticate');
      }
    },
  };
}

/** Derives the index AES key from 32 random master bytes (kept sealed under the account key by the main thread). Non-extractable. */
export async function deriveIndexKey(master: Uint8Array, subtle: SubtleCrypto = crypto.subtle): Promise<CryptoKey> {
  const base = await subtle.importKey('raw', master as BufferSource, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('search-index-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
