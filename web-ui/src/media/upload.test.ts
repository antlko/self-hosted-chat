// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { CHUNK_CT_SIZE, CHUNK_SIZE, decryptMedia, encryptMedia, randomBytes } from '../crypto';
import { toB64u } from './b64';
import { sha256 } from './sha256';
import { type UploadDeps, UploadJob, ciphertextSize } from './upload';

/** Byte equality without materialising multi-MB JS arrays (Array.from + toEqual took seconds and tripped the 5 s timeout under load). */
function expectBytes(got: Uint8Array, want: Uint8Array): void {
  expect(got.length).toBe(want.length);
  expect(Buffer.compare(got, want)).toBe(0);
}

/** In-memory server with the real protocol (segments, resume point, 409 on wrong offset, quota/size errors). */
class FakeServer {
  data = new Map<string, Uint8Array>();
  complete = new Set<string>();
  posts: { offset: number; len: number }[] = [];
  deletes: string[] = [];
  failNext: Array<'network' | 500 | 429 | 413 | 404 | 'quota' | 'daily' | 'busy' | 'storage' | 'expired' | 'drop-after'> = [];
  offline = false;

  fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError('offline');
    const u = new URL(url, 'http://x');
    const j = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (init?.method === 'DELETE') {
      this.deletes.push(u.pathname);
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith('/state')) {
      const id = u.pathname.split('/')[3]!;
      if (!this.data.has(id)) return j(404, { error: 'not_found' });
      return j(200, { received: this.data.get(id)!.length, total: 0, complete: this.complete.has(id) });
    }
    const f = this.failNext.shift();
    if (f === 'network') throw new TypeError('reset');
    if (f === 500) return j(500, { error: 'internal' });
    if (f === 429) return j(429, { error: 'rate_limited' });
    if (f === 413) return j(413, { error: 'too_large' });
    if (f === 'quota') return j(413, { error: 'quota_exceeded' });
    if (f === 404) return j(404, { error: 'not_found' });
    if (f === 'daily') return j(413, { error: 'daily_limit_exceeded', resetAt: '2026-12-11T10:00:00Z' });
    if (f === 'busy') return j(429, { error: 'too_many_big' });
    if (f === 'storage') return j(507, { error: 'insufficient_storage' });
    if (f === 'expired') return j(410, { error: 'expired' });
    const id = u.searchParams.get('id')!;
    const offset = Number(u.searchParams.get('offset'));
    const total = Number(u.searchParams.get('total'));
    const body = init!.body as Uint8Array;
    const cur = this.data.get(id) ?? new Uint8Array(0);
    if (cur.length !== offset) return j(409, { error: 'conflict', received: cur.length });
    const next = new Uint8Array(cur.length + body.length);
    next.set(cur);
    next.set(body, cur.length);
    this.data.set(id, next);
    this.posts.push({ offset, len: body.length });
    if (next.length === total) this.complete.add(id);
    if (f === 'drop-after') throw new TypeError('response lost');
    return j(200, { id, received: next.length, complete: next.length === total });
  };
}

const deps = (s: FakeServer, onlineCbs: Array<() => void> = []): UploadDeps => ({
  fetch: s.fetch,
  sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
  random: () => 0.5,
  onOnline: (cb) => {
    onlineCbs.push(cb);
    return () => undefined;
  },
});

const mk = (bytes: number) => {
  const plain = randomBytes(bytes);
  const key = randomBytes(32);
  const prefix = randomBytes(8);
  return { plain, key, prefix, params: { chatId: 'c', mediaId: '11111111-2222-4333-8444-555555555555', key, prefix, blob: new Blob([plain]) } };
};

describe('uploader resume edge cases', () => {
  it('server part file ends mid-segment (crash): the tail is sent from `received`, nothing is skipped or duplicated', async () => {
    const s = new FakeServer();
    const m = mk(CHUNK_SIZE * 20);
    const full = await encryptMedia(m.key, m.prefix, m.plain);
    s.data.set(m.params.mediaId, full.slice(0, 7_777)); // not a chunk or segment boundary
    const job = new UploadJob(m.params, deps(s));
    expect(await job.start()).toBe('done');
    expect(s.posts[0]).toMatchObject({ offset: 7_777 });
    expectBytes(s.data.get(m.params.mediaId)!, full);
  });

  it('a permanent 409 offset conflict fails after bounded retries instead of looping', async () => {
    const s = new FakeServer();
    const orig = s.fetch;
    let posts = 0;
    s.fetch = async (u: string, i?: RequestInit) => {
      if (i?.method === 'POST') {
        posts++;
        return new Response(JSON.stringify({ error: 'conflict', received: 0 }), { status: 409 });
      }
      return orig(u, i);
    };
    const job = new UploadJob(mk(50_000).params, deps(s));
    expect(await job.start()).toBe('failed');
    expect(posts).toBeLessThanOrEqual(7);
  });
});

describe('uploader', () => {
  it('uploads real ciphertext in segments; digest and size match; decrypts back', async () => {
    const s = new FakeServer();
    const m = mk(CHUNK_SIZE * 35 + 123); // 36 chunks -> 3 segments (16+16+4)
    const job = new UploadJob(m.params, deps(s));
    expect(await job.start()).toBe('done');
    const ct = s.data.get(m.params.mediaId)!;
    expect(ct.length).toBe(ciphertextSize(m.plain.length));
    expect(s.posts.map((p) => p.offset)).toEqual([0, 16 * CHUNK_CT_SIZE, 32 * CHUNK_CT_SIZE]);
    expectBytes(await decryptMedia(m.key, m.prefix, ct), m.plain);
    expect(job.result).toEqual({ ctSha256: toB64u(sha256(ct)), ctSize: ct.length });
    expectBytes(ct, await encryptMedia(m.key, m.prefix, m.plain)); // deterministic
    expect(job.progress).toBe(1);
  });

  it('handles empty and exact-multiple sizes', async () => {
    for (const n of [0, CHUNK_SIZE, CHUNK_SIZE * 16]) {
      const s = new FakeServer();
      const m = mk(n);
      const job = new UploadJob(m.params, deps(s));
      expect(await job.start(), `n=${n}`).toBe('done');
      expect(s.data.get(m.params.mediaId)!.length).toBe(ciphertextSize(n));
      expectBytes(await decryptMedia(m.key, m.prefix, s.data.get(m.params.mediaId)!), m.plain);
    }
  });

  it('resumes after a dropped connection without re-sending what the server has; lost final response is idempotent', async () => {
    const s = new FakeServer();
    const m = mk(CHUNK_SIZE * 40);
    s.failNext = [undefined as never, 'network']; // 1st post ok, 2nd post dies
    const job = new UploadJob(m.params, deps(s));
    const states: string[] = [];
    job.subscribe(() => states.push(job.state));
    expect(await job.start()).toBe('done');
    expect(states).toContain('waiting');
    // segment 0 was sent once only; the resumed pass skipped it
    expect(s.posts.filter((p) => p.offset === 0)).toHaveLength(1);
    expectBytes(s.data.get(m.params.mediaId)!, await encryptMedia(m.key, m.prefix, m.plain));
  });

  it('a response lost after the server stored the segment: the retry continues, no duplicate data', async () => {
    const s = new FakeServer();
    const m = mk(CHUNK_SIZE * 20);
    s.failNext = ['drop-after'];
    const job = new UploadJob(m.params, deps(s));
    expect(await job.start()).toBe('done');
    expect(s.posts.filter((p) => p.offset === 0)).toHaveLength(1);
    expect(s.data.get(m.params.mediaId)!.length).toBe(ciphertextSize(m.plain.length));
  });

  it('offline: waits, then finishes when the network is back', async () => {
    const s = new FakeServer();
    const cbs: Array<() => void> = [];
    const d = deps(s, cbs);
    d.sleep = () => new Promise(() => undefined); // never wakes by itself: only `online` does
    const m = mk(50_000);
    s.offline = true;
    const job = new UploadJob(m.params, d);
    const done = job.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(job.state).toBe('waiting');
    s.offline = false;
    cbs.forEach((c) => c());
    expect(await done).toBe('done');
  });

  it('fatal errors fail (no endless retry); retry() resumes; quota and size are distinguished', async () => {
    const s = new FakeServer();
    const m = mk(50_000);
    s.failNext = ['quota'];
    const job = new UploadJob(m.params, deps(s));
    expect(await job.start()).toBe('failed');
    expect(job.error).toBe('quota');
    expect(await job.retry()).toBe('done');
    const s2 = new FakeServer();
    s2.failNext = [413];
    const j2 = new UploadJob(mk(10).params, deps(s2));
    expect(await j2.start()).toBe('failed');
    expect(j2.error).toBe('too_large');
    const s3 = new FakeServer();
    s3.failNext = [404];
    const j3 = new UploadJob(mk(10).params, deps(s3));
    expect(await j3.start()).toBe('failed');
    expect(j3.error).toBe('not_found');
  });

  it('retryable server errors (500, 429) back off and succeed', async () => {
    const s = new FakeServer();
    s.failNext = [500, 429];
    const job = new UploadJob(mk(30_000).params, deps(s));
    expect(await job.start()).toBe('done');
    expect(job.attempts).toBe(2);
  });

  it('cancel aborts, tells the server to delete, and never reports done', async () => {
    const s = new FakeServer();
    const m = mk(CHUNK_SIZE * 64);
    const d = deps(s);
    let gate!: () => void;
    const hold = new Promise<void>((r) => (gate = r));
    const inner = d.fetch;
    d.fetch = async (u, i) => {
      if (i?.method === 'POST') await hold;
      return inner(u, i);
    };
    const job = new UploadJob(m.params, d);
    const p = job.start();
    await new Promise((r) => setTimeout(r, 10));
    job.cancel();
    gate();
    expect(await p).toBe('canceled');
    expect(job.state).toBe('canceled');
    expect(s.deletes).toEqual([`/api/media/${m.params.mediaId}`]);
    expect(await job.start()).toBe('canceled');
  });
});

describe('big files', () => {
  it('the new server answers map to their own, non-retried errors', async () => {
    for (const [f, code] of [
      ['daily', 'daily'],
      ['busy', 'busy'],
      ['storage', 'storage'],
      ['expired', 'expired'],
    ] as const) {
      const s = new FakeServer();
      s.failNext = [f];
      const job = new UploadJob(mk(10).params, deps(s));
      expect(await job.start()).toBe('failed');
      expect(job.error).toBe(code);
      expect(job.attempts).toBe(1); // no blind retry of a budget or disk problem
    }
  });

  it('a file over the small cap goes in ~7.5 MiB segments, a small one in ~1 MiB segments (same bytes either way)', async () => {
    const size = 2 * 1024 * 1024 + 17;
    const big = mk(size);
    const s1 = new FakeServer();
    const j1 = new UploadJob({ ...big.params, bigFrom: 1024 * 1024 }, deps(s1));
    expect(await j1.start()).toBe('done');
    const small = new FakeServer();
    const j2 = new UploadJob({ ...big.params, mediaId: '11111111-2222-4333-8444-555555555556', bigFrom: 100 * 1024 * 1024 }, deps(small));
    expect(await j2.start()).toBe('done');
    expect(s1.posts.length).toBe(1); // ~2 MiB fits one big segment
    expect(small.posts.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...s1.posts.map((p) => p.len))).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(j1.result!.ctSha256).toBe(j2.result!.ctSha256);
  });
});
