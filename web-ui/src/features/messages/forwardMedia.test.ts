import { beforeEach, describe, expect, it, vi } from 'vitest';

const sender = { photos: vi.fn(), file: vi.fn(), voice: vi.fn(), vnote: vi.fn(), reference: vi.fn() };
const net = { fetchMediaBlob: vi.fn(async () => new Blob(['x'])), addMediaRef: vi.fn<(id: string, chat: string) => Promise<boolean>>(async () => true) };
vi.mock('../media/sender', () => ({ sender: () => sender }));
vi.mock('../media/net', () => ({ fetchMediaBlob: (...a: unknown[]) => (net.fetchMediaBlob as (...x: unknown[]) => unknown)(...a), addMediaRef: (...a: unknown[]) => (net.addMediaRef as (...x: unknown[]) => unknown)(...a), limited: <T,>(f: () => Promise<T>) => f() }));

import { mediaCache } from '../../media/cache';
import { forwardMedia } from './forwardMedia';

const body = { v: 1, t: 'file', mediaId: 'm', key: 'k', noncePrefix: 'n', ctSha256: 'c', mime: 'a/b', size: 1, name: 'f', reply: { from: 'x' } } as never;

beforeEach(() => {
  for (const f of Object.values(sender)) f.mockReset();
  net.fetchMediaBlob.mockClear();
  net.addMediaRef.mockReset().mockResolvedValue(true);
});

describe('forwardMedia by reference', () => {
  it('happy path: a ref per target, the same key in the body, no download and no upload', async () => {
    const failed = await forwardMedia(body, ['a', 'b'], { name: 'N' });
    expect(failed).toEqual([]);
    expect(net.addMediaRef.mock.calls).toEqual([['m', 'a'], ['m', 'b']]);
    expect(net.fetchMediaBlob).not.toHaveBeenCalled();
    expect(sender.file).not.toHaveBeenCalled();
    expect(sender.reference).toHaveBeenCalledTimes(2);
    const sent = sender.reference.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent).toMatchObject({ t: 'file', mediaId: 'm', key: 'k', noncePrefix: 'n', fwd: { name: 'N' } });
    expect(sent).not.toHaveProperty('reply');
  });

  it('an album needs a ref for every photo', async () => {
    const album = { v: 1, t: 'photo', mediaId: 'p1', key: 'k', noncePrefix: 'n', ctSha256: 'c', mime: 'image/jpeg', size: 1, w: 1, h: 1, more: [{ mediaId: 'p2' }] } as never;
    await forwardMedia(album, ['a'], { name: 'N' });
    expect(net.addMediaRef.mock.calls).toEqual([['p1', 'a'], ['p2', 'a']]);
    expect(sender.reference).toHaveBeenCalledTimes(1);
  });

  it.each([404, 410])('the server says the blob is gone (%i): that target falls back to download + re-upload, the others stay references', async () => {
    net.addMediaRef.mockImplementation(async (_id: string, chat: string) => chat !== 'b');
    const failed = await forwardMedia(body, ['a', 'b'], { name: 'N' });
    expect(failed).toEqual([]);
    expect(sender.reference).toHaveBeenCalledTimes(1);
    expect(net.fetchMediaBlob).toHaveBeenCalledTimes(1);
    expect(sender.file).toHaveBeenCalledTimes(1);
    expect(sender.file.mock.calls[0]![0]).toBe('b');
  });

  it('a network error on the ref reports that target as failed without falling back', async () => {
    net.addMediaRef.mockImplementation(async (_id: string, chat: string) => {
      if (chat === 'b') throw new Error('ref 500');
      return true;
    });
    expect(await forwardMedia(body, ['a', 'b', 'c'], { name: 'N' })).toEqual(['b']);
    expect(sender.reference).toHaveBeenCalledTimes(2);
    expect(net.fetchMediaBlob).not.toHaveBeenCalled();
  });

  it('a refused queue (engine error) fails only that target', async () => {
    sender.reference.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(undefined);
    expect(await forwardMedia(body, ['a', 'b', 'c'], { name: 'N' })).toEqual(['b']);
  });

  it('an attachment whose message was deleted for everyone meanwhile is not forwarded', async () => {
    mediaCache.purge('gone');
    await expect(forwardMedia({ ...(body as object), mediaId: 'gone' } as never, ['a'], { name: 'N' })).rejects.toThrow('deleted');
    expect(net.addMediaRef).not.toHaveBeenCalled();
    expect(sender.reference).not.toHaveBeenCalled();
  });
});

describe('forwardMedia fallback path reports per target', () => {
  it('a throw partway does not fail the targets already queued', async () => {
    net.addMediaRef.mockResolvedValue(false);
    sender.file.mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      throw new Error('x');
    });
    const failed = await forwardMedia(body, ['a', 'b', 'c'], { name: 'N' });
    expect(failed).toEqual(['b']);
    expect(sender.file).toHaveBeenCalledTimes(3);
  });
});
