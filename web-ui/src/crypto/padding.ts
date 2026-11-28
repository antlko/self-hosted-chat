import { type Bytes } from './bytes';
import { CryptoError } from './errors';

export const PAD_BLOCK = 256;
export const MAX_PLAINTEXT = 4 * 1024 * 1024;

/** Append 0x80 then zeros to a multiple of 256 bytes. */
export function pad(plaintext: Uint8Array): Bytes {
  if (plaintext.length > MAX_PLAINTEXT) throw new CryptoError('MALFORMED', 'plaintext too large');
  const total = Math.ceil((plaintext.length + 1) / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(total);
  out.set(plaintext);
  out[plaintext.length] = 0x80;
  return out;
}

export function unpad(padded: Uint8Array): Bytes {
  if (padded.length === 0 || padded.length % PAD_BLOCK !== 0) throw new CryptoError('MALFORMED', 'bad padded length');
  let i = padded.length - 1;
  while (i >= 0 && padded[i] === 0) i--;
  if (i < 0 || padded[i] !== 0x80) throw new CryptoError('MALFORMED', 'bad padding');
  return padded.slice(0, i);
}
