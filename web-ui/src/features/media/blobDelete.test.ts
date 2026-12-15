import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushBlobDeletes, queueBlobDeletes } from './blobDelete';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const KEY = 'chat.blobDeletes';
const ids = (): string[] => (JSON.parse(localStorage.getItem(KEY) ?? '[]') as { id: string }[]).map((e) => e.id);

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('blob deletes after "delete for everyone"', () => {
  it('asks the server with the msg=deleted flag and forgets the id on 204', async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', f);
    queueBlobDeletes([A, A, 'not-a-uuid']);
    await flushBlobDeletes();
    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith(`/api/media/${A}?msg=deleted`, expect.objectContaining({ method: 'DELETE' }));
    expect(ids()).toEqual([]);
  });

  it('404 (already gone / not mine) ends it; offline and 5xx keep the id until a later flush succeeds', async () => {
    const answers: (number | 'net')[] = [404, 'net'];
    vi.stubGlobal('fetch', vi.fn(async () => {
      const a = answers.shift()!;
      if (a === 'net') throw new Error('offline');
      return new Response(null, { status: a });
    }));
    queueBlobDeletes([A, B]);
    await flushBlobDeletes();
    expect(ids()).toEqual([B]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
    await flushBlobDeletes();
    expect(ids()).toEqual([B]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    await flushBlobDeletes();
    expect(ids()).toEqual([]);
  });

  it('drops entries older than a week and ignores corrupt storage', async () => {
    const f = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', f);
    localStorage.setItem(KEY, JSON.stringify([{ id: A, at: Date.now() - 8 * 24 * 3600 * 1000 }]));
    await flushBlobDeletes();
    expect(f).not.toHaveBeenCalled();
    expect(ids()).toEqual([]);
    localStorage.setItem(KEY, '{nope');
    await expect(flushBlobDeletes()).resolves.toBeUndefined();
  });
});
