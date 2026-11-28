/** Typed errors: every public crypto function throws only CryptoError. */
export type CryptoErrorCode =
  | 'MALFORMED' // wrong length / structure / encoding
  | 'AUTH_FAILED' // signature or AEAD tag check failed
  | 'REPLAY' // counter already consumed or key expired
  | 'TOO_FAR_AHEAD' // counter beyond max skip
  | 'SENDER_KEY_MISMATCH' // envelope skId differs from chain
  | 'UNSUPPORTED' // unknown version/type
  | 'INTERNAL'; // unexpected platform failure (never contains secrets)

export class CryptoError extends Error {
  readonly code: CryptoErrorCode;
  constructor(code: CryptoErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'CryptoError';
    this.code = code;
  }
}

/** Runs fn; any non-CryptoError becomes CryptoError(fallback). Messages never include inputs. */
export async function guard<T>(fn: () => Promise<T>, fallback: CryptoErrorCode = 'INTERNAL'): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof CryptoError) throw e;
    throw new CryptoError(fallback);
  }
}

export function guardSync<T>(fn: () => T, fallback: CryptoErrorCode = 'MALFORMED'): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CryptoError) throw e;
    throw new CryptoError(fallback);
  }
}
