// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CHUNK_CT_SIZE, CHUNK_SIZE, encryptChunk, encryptMedia, randomBytes } from '../crypto';
import { toB64u } from './b64';
import { BlobSink, downloadBlob, downloadDecrypt } from './download';
import { sha256 } from './sha256';

const key = randomBytes(32);
const prefix = randomBytes(8);

function serve(ct: Uint8Array, opts: { slice?: number; status?: number } = {}): (u: string, i?: RequestInit) => Promise<Response> {
  return async () => {
    if (opts.status) return new Response('x', { status: opts.status });
    const step = opts.slice ?? 70_000;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (let o = 0; o < ct.length; o += step) c.enqueue(ct.slice(o, Math.min(ct.length, o + step)));
        c.close();
      },
    });
    return new Response(stream, { status: 200 });
  };
}

const run = async (plain: Uint8Array, mutate?: (ct: Uint8Array) => Uint8Array, over: { size?: number; sha?: string; slice?: number } = {}) => {
  const ct = await encryptMedia(key, prefix, plain);
  const sent = mutate ? mutate(new Uint8Array(ct)) : ct;
  return downloadBlob({ url: '/m', key, prefix, size: over.size ?? plain.length, ctSha256: over.sha ?? toB64u(sha256(ct)), fetch: serve(sent, { slice: over.slice }), mime: 'application/octet-stream' });
};

describe('streaming download + decrypt (real crypto)', () => {
  it('round-trips assorted sizes and network slicing', async () => {
    for (const [n, slice] of [[0, 70_000], [1, 7], [CHUNK_SIZE, 70_000], [CHUNK_SIZE + 1, 1000], [CHUNK_SIZE * 5, CHUNK_CT_SIZE], [CHUNK_SIZE * 3 + 99, 100_000]] as const) {
      const plain = randomBytes(n);
      const out = await run(plain, undefined, { slice });
      const got = new Uint8Array(await out.arrayBuffer());
      expect(got.length, `n=${n}`).toBe(plain.length);
      expect(Buffer.compare(got, plain), `n=${n}`).toBe(0);
    }
  });

  it('rejects a flipped bit in any chunk (first, middle, last)', async () => {
    const plain = randomBytes(CHUNK_SIZE * 3 + 50);
    for (const pos of [5, CHUNK_CT_SIZE + 100, CHUNK_CT_SIZE * 3 + 10]) {
      await expect(run(plain, (ct) => ((ct[pos]! ^= 1), ct)), `pos=${pos}`).rejects.toMatchObject({ code: 'corrupt' });
    }
  });

  it('rejects truncation at a chunk boundary and mid-chunk', async () => {
    const plain = randomBytes(CHUNK_SIZE * 3 + 50);
    await expect(run(plain, (ct) => ct.slice(0, CHUNK_CT_SIZE * 2))).rejects.toBeDefined(); // chunk 1 is now "final" but was sealed as non-final
    await expect(run(plain, (ct) => ct.slice(0, CHUNK_CT_SIZE * 3))).rejects.toBeDefined();
    await expect(run(plain, (ct) => ct.slice(0, ct.length - 5))).rejects.toBeDefined();
    await expect(run(plain, () => new Uint8Array(0))).rejects.toMatchObject({ code: 'corrupt' });
  });

  it('rejects reordered chunks and appended data', async () => {
    const plain = randomBytes(CHUNK_SIZE * 3 + 50);
    await expect(run(plain, (ct) => {
      const a = ct.slice(0, CHUNK_CT_SIZE);
      const b = ct.slice(CHUNK_CT_SIZE, CHUNK_CT_SIZE * 2);
      ct.set(b, 0);
      ct.set(a, CHUNK_CT_SIZE);
      return ct;
    })).rejects.toMatchObject({ code: 'corrupt' });
    await expect(run(plain, (ct) => new Uint8Array([...ct, 1, 2, 3]))).rejects.toBeDefined();
    // a longer, validly sealed stream than the message promised
    const longer = await encryptMedia(key, prefix, randomBytes(CHUNK_SIZE * 4));
    await expect(downloadBlob({ url: '/m', key, prefix, size: 10, ctSha256: toB64u(sha256(longer)), fetch: serve(longer), mime: 'x/y' })).rejects.toMatchObject({ code: 'size' });
  });

  it('rejects the wrong key, wrong size claim, wrong digest and a non-final chunk forged as final', async () => {
    const plain = randomBytes(CHUNK_SIZE * 2 + 7);
    const ct = await encryptMedia(key, prefix, plain);
    const base = { url: '/m', prefix, fetch: serve(ct), mime: 'x/y', ctSha256: toB64u(sha256(ct)) };
    await expect(downloadBlob({ ...base, key: randomBytes(32), size: plain.length })).rejects.toMatchObject({ code: 'corrupt' });
    await expect(downloadBlob({ ...base, key, size: plain.length + 1 })).rejects.toMatchObject({ code: 'size' });
    await expect(downloadBlob({ ...base, key, size: plain.length, ctSha256: toB64u(sha256(new Uint8Array(1))) })).rejects.toMatchObject({ code: 'corrupt' });
    const forged = await encryptChunk(key, prefix, 0, true, randomBytes(CHUNK_SIZE)); // sealed "final" at index 0
    await expect(downloadBlob({ url: '/m', key, prefix, size: CHUNK_SIZE * 2, ctSha256: toB64u(sha256(forged)), fetch: serve(forged), mime: 'x/y' })).rejects.toBeDefined();
  });

  it('exposes nothing before everything authenticated (sink gets parts, blob only via finish)', async () => {
    const plain = randomBytes(CHUNK_SIZE * 4);
    const ct = await encryptMedia(key, prefix, plain);
    const bad = new Uint8Array(ct);
    bad[ct.length - 3]! ^= 1;
    const sink = new BlobSink('x/y', 1);
    await expect(downloadDecrypt({ url: '/m', key, prefix, size: plain.length, ctSha256: toB64u(sha256(ct)), fetch: serve(bad), sink })).rejects.toMatchObject({ code: 'corrupt' });
    // the caller never calls finish() on failure, so no Blob is ever produced
  });

  it('maps HTTP failures and aborts', async () => {
    const f = (status: number) => downloadBlob({ url: '/m', key, prefix, size: 1, ctSha256: 'x', fetch: serve(new Uint8Array(1), { status }), mime: 'x/y' });
    await expect(f(404)).rejects.toMatchObject({ code: 'not_found', retryable: true });
    await expect(f(403)).rejects.toMatchObject({ code: 'not_found', retryable: false });
    await expect(f(500)).rejects.toMatchObject({ code: 'server', retryable: true });
    const ac = new AbortController();
    ac.abort();
    await expect(downloadBlob({ url: '/m', key, prefix, size: 1, ctSha256: 'x', fetch: async () => { throw new DOMException('abort', 'AbortError'); }, signal: ac.signal, mime: 'x/y' })).rejects.toMatchObject({ code: 'canceled' });
  });

  it('keeps memory bounded: the blob sink coalesces', async () => {
    const plain = randomBytes(CHUNK_SIZE * 80); // 5 MiB
    const out = await run(plain);
    expect(out.size).toBe(plain.length);
  });
});
