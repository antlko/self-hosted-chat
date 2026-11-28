// Shared helpers for crypto tests (not a test file itself).
import { type Bytes, fromHex } from './bytes';
import vectorsRaw from '../../../docs/PROTOCOL-vectors.json?raw';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type J = any;
export const vectors: J = JSON.parse(vectorsRaw);
export const h = (s: string): Bytes => fromHex(s);

export function pattern(n: number): Bytes {
  const b = new Uint8Array(n);
  for (let j = 0; j < n; j++) b[j] = (j * 7 + 3) & 0xff;
  return b;
}

export const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;
