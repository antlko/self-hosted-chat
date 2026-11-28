import { CryptoError } from './errors';

export type Bytes = Uint8Array<ArrayBuffer>;

export const enc = new TextEncoder();

export function ascii(s: string): Bytes {
  return enc.encode(s) as Bytes;
}

export function concat(...parts: Uint8Array[]): Bytes {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u32(v: number): Bytes {
  if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new CryptoError('MALFORMED', 'u32 out of range');
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, false);
  return b;
}

export function readU32(b: Uint8Array, off: number): number {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(off, false);
}

/** Copy into a fresh ArrayBuffer-backed array (also detaches from caller-owned memory). */
export function copy(b: Uint8Array): Bytes {
  const out = new Uint8Array(b.length);
  out.set(b);
  return out;
}

export function expectLen(b: unknown, len: number, what: string): asserts b is Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== len) throw new CryptoError('MALFORMED', `${what}: expected ${len} bytes`);
}

/** Constant-time equality (length difference leaks only the length). */
export function ctEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export function wipe(...bs: (Uint8Array | undefined)[]): void {
  for (const b of bs) b?.fill(0);
}

export function toHex(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

export function fromHex(h: string): Bytes {
  if (h.length % 2 !== 0 || /[^0-9a-f]/i.test(h)) throw new CryptoError('MALFORMED', 'bad hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const B64 = /^[A-Za-z0-9_-]*$/;

export function toBase64Url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Strict unpadded base64url decode. */
export function fromBase64Url(s: string): Bytes {
  if (typeof s !== 'string' || !B64.test(s) || s.length % 4 === 1) throw new CryptoError('MALFORMED', 'bad base64url');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (toBase64Url(out) !== s) throw new CryptoError('MALFORMED', 'non-canonical base64url');
  return out;
}

export function randomBytes(n: number): Bytes {
  const out = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536) globalThis.crypto.getRandomValues(out.subarray(o, Math.min(o + 65536, n))); // WebCrypto limit per call
  return out;
}

export function randomU32(): number {
  return readU32(randomBytes(4), 0);
}
