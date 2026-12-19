import { afterEach, describe, expect, it, vi } from 'vitest';
import { addMediaRef } from './net';

afterEach(() => vi.unstubAllGlobals());
const answer = (status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })));

describe('addMediaRef', () => {
  it('204 is a ref, 404 and 410 mean the blob is gone (caller falls back)', async () => {
    answer(204);
    expect(await addMediaRef('m', 'c')).toBe(true);
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('/api/media/m/ref?chat=c');
    expect(vi.mocked(fetch).mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    for (const s of [404, 410]) {
      answer(s);
      expect(await addMediaRef('m', 'c')).toBe(false);
    }
  });
  it('anything else throws (retryable, never a fallback)', async () => {
    for (const s of [429, 500, 401]) {
      answer(s);
      await expect(addMediaRef('m', 'c')).rejects.toThrow();
    }
  });
});
