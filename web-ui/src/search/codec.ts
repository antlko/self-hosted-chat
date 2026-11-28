/** Binary codec for index chunks (plaintext side; sealing happens in sealer.ts). Doc keys are doubles < 2^53. */

const te = new TextEncoder();
const td = new TextDecoder();

export class Writer {
  buf: Uint8Array;
  len = 0;
  constructor(cap = 4096) {
    this.buf = new Uint8Array(cap);
  }
  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let c = this.buf.length * 2;
    while (c < this.len + n) c *= 2;
    const nb = new Uint8Array(c);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
  }
  byte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b;
  }
  /** Unsigned LEB128 for integers up to 2^53 (no bit ops above 2^31). */
  varint(v: number): void {
    this.ensure(8);
    while (v >= 128) {
      this.buf[this.len++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.buf[this.len++] = v;
  }
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  result(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

export class Reader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}
  byte(): number {
    if (this.pos >= this.buf.length) throw new Error('truncated');
    return this.buf[this.pos++]!;
  }
  varint(): number {
    let r = 0;
    let mul = 1;
    for (;;) {
      const b = this.byte();
      r += (b & 127) * mul;
      if (b < 128) return r;
      mul *= 128;
      if (mul > 2 ** 56) throw new Error('varint overflow');
    }
  }
  bytes(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) throw new Error('truncated');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

/** Postings of one term: ascending doc keys + one info byte each (tf nibble | length bucket nibble). */
export interface Postings {
  keys: Float64Array;
  info: Uint8Array;
}

export interface ChunkEntry {
  term: string;
  /** Number of postings (known without decoding). */
  n: number;
  /** Byte range of the encoded postings inside the chunk plaintext. */
  off: number;
  end: number;
}

export interface DecodedChunk {
  data: Uint8Array;
  entries: ChunkEntry[];
}

export const CHUNK_VERSION = 1;

function sharedPrefix(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/** Builds one chunk; terms must be added in ascending order. */
export class ChunkBuilder {
  private w = new Writer(32768);
  private prev: Uint8Array = new Uint8Array(0);
  count = 0;
  firstTerm: string | null = null;
  lastTerm: string | null = null;
  postingCount = 0;
  constructor() {
    this.w.byte(CHUNK_VERSION);
  }
  get size(): number {
    return this.w.len;
  }
  add(term: string, p: Postings): void {
    const tb = te.encode(term);
    const sp = sharedPrefix(this.prev, tb);
    this.w.varint(sp);
    this.w.varint(tb.length - sp);
    this.w.bytes(tb.subarray(sp));
    const n = p.keys.length;
    this.w.varint(n);
    const body = new Writer(n * 3 + 8);
    let last = 0;
    for (let i = 0; i < n; i++) {
      const k = p.keys[i]!;
      body.varint(k - last);
      last = k;
    }
    for (let i = 0; i < n; i++) body.byte(p.info[i]!);
    const b = body.result();
    this.w.varint(b.length);
    this.w.bytes(b);
    this.prev = tb;
    if (this.firstTerm === null) this.firstTerm = term;
    this.lastTerm = term;
    this.count++;
    this.postingCount += n;
  }
  finish(): Uint8Array {
    return this.w.result();
  }
}

/** Parses the term directory of a chunk (postings stay encoded until requested). */
export function decodeChunk(data: Uint8Array): DecodedChunk {
  const r = new Reader(data);
  if (r.byte() !== CHUNK_VERSION) throw new Error('bad chunk version');
  const entries: ChunkEntry[] = [];
  let prev: Uint8Array = new Uint8Array(0);
  while (r.pos < data.length) {
    const sp = r.varint();
    const sl = r.varint();
    const suffix = r.bytes(sl);
    const tb = new Uint8Array(sp + sl);
    tb.set(prev.subarray(0, sp));
    tb.set(suffix, sp);
    const n = r.varint();
    const blen = r.varint();
    const off = r.pos;
    r.bytes(blen);
    entries.push({ term: td.decode(tb), n, off, end: r.pos });
    prev = tb;
  }
  return { data, entries };
}

export function decodePostings(data: Uint8Array, e: ChunkEntry): Postings {
  const r = new Reader(data.subarray(e.off, e.end));
  const keys = new Float64Array(e.n);
  let last = 0;
  for (let i = 0; i < e.n; i++) {
    last += r.varint();
    keys[i] = last;
  }
  const info = r.bytes(e.n).slice();
  return { keys, info };
}

/** Approximate retained size of a decoded chunk (for the LRU budget). */
export function chunkCost(c: DecodedChunk): number {
  return c.data.length + c.entries.length * 96;
}

/** info byte helpers: tf (1..15) in the high nibble, document length bucket in the low nibble. */
export const packInfo = (tf: number, len: number): number => (Math.min(15, tf) << 4) | lenBucket(len);
export const infoTf = (b: number): number => b >> 4;
export function lenBucket(len: number): number {
  return Math.min(15, Math.floor(Math.log2(len + 1) * 2));
}
export const bucketLen = (b: number): number => Math.pow(2, (b + 0.5) / 2) - 1;
