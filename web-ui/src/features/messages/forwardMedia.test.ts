import { beforeEach, describe, expect, it, vi } from 'vitest';

const sender = { photos: vi.fn(), file: vi.fn(), voice: vi.fn() };
vi.mock('../media/sender', () => ({ sender: () => sender }));
vi.mock('../media/net', () => ({ fetchMediaBlob: async () => new Blob(['x']), limited: <T,>(f: () => Promise<T>) => f() }));

import { mediaCache } from '../../media/cache';
import { forwardMedia } from './forwardMedia';

const body = { v: 1, t: 'file', mediaId: 'm', key: 'k', noncePrefix: 'n', ctSha256: 'c', mime: 'a/b', size: 1, name: 'f' } as never;

beforeEach(() => {
  for (const f of Object.values(sender)) f.mockReset();
});

describe('forwardMedia reports per target', () => {
  it('a throw partway does not fail the targets already queued', async () => {
    sender.file.mockImplementationOnce(() => undefined).mockImplementationOnce(() => {
      throw new Error('x');
    });
    const failed = await forwardMedia(body, ['a', 'b', 'c'], { name: 'N' });
    expect(failed).toEqual(['b']);
    expect(sender.file).toHaveBeenCalledTimes(3);
  });

  it('an attachment whose message was deleted for everyone meanwhile is not forwarded', async () => {
    mediaCache.purge('gone');
    await expect(forwardMedia({ ...(body as object), mediaId: 'gone' } as never, ['a'], { name: 'N' })).rejects.toThrow('deleted');
    expect(sender.file).not.toHaveBeenCalled();
  });
});
