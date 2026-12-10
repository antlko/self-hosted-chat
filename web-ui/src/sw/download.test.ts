import { describe, expect, it } from 'vitest';
import { DL_PREFIX, disposition, handleDownload, openDownload } from './download';

const url = (id: string) => new URL(`https://x.test${DL_PREFIX}${id}`);

describe('streamed download (service worker side)', () => {
  it('streams what the page sends, asks for one chunk per pull, with attachment headers', async () => {
    const ch = new MessageChannel();
    const seen: string[] = [];
    ch.port1.onmessage = (e) => {
      const t = (e.data as { t: string }).t;
      seen.push(t);
      if (t === 'pull') {
        const n = seen.filter((x) => x === 'pull').length;
        if (n <= 3) ch.port1.postMessage({ t: 'chunk', buf: new Uint8Array([n, n]).buffer });
        else ch.port1.postMessage({ t: 'end' });
      }
    };
    expect(openDownload('abcdefgh1234', 'my "file".bin', 6, ch.port2 as never, () => 0)).toBe(true);
    const res = handleDownload(url('abcdefgh1234'))!;
    expect(res.headers.get('Content-Disposition')).toContain('attachment');
    expect(res.headers.get('Content-Length')).toBe('6');
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
    const buf = new Uint8Array(await res.arrayBuffer());
    expect([...buf]).toEqual([1, 1, 2, 2, 3, 3]);
    ch.port1.close();
  });

  it('an id works once; unknown ids and foreign paths are not served', () => {
    const ch = new MessageChannel();
    openDownload('onceonce1234', 'a', 1, ch.port2 as never, () => 0);
    expect(handleDownload(url('onceonce1234'))).not.toBeNull();
    expect(handleDownload(url('onceonce1234'))!.status).toBe(404);
    expect(handleDownload(new URL('https://x.test/assets/app.js'))).toBeNull();
    ch.port1.close();
  });

  it('refuses malformed ids and negative sizes', () => {
    const ch = new MessageChannel();
    expect(openDownload('../x', 'a', 1, ch.port2 as never, () => 0)).toBe(false);
    expect(openDownload('okokokok1234', 'a', -1, ch.port2 as never, () => 0)).toBe(false);
    ch.port1.close();
  });

  it('abort errors the stream (the browser marks the download failed)', async () => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => {
      if ((e.data as { t: string }).t === 'pull') ch.port1.postMessage({ t: 'abort' });
    };
    openDownload('abortabort12', 'a', 5, ch.port2 as never, () => 0);
    const res = handleDownload(url('abortabort12'))!;
    await expect(res.arrayBuffer()).rejects.toBeTruthy();
    ch.port1.close();
  });

  it('disposition never lets a hostile name break out of the header', () => {
    const d = disposition('a"; x=y\r\nSet-Cookie: z‮.txt');
    expect(d).not.toMatch(/[\r\n]/);
    expect(d.startsWith('attachment; filename="')).toBe(true);
    expect(d).toContain("filename*=UTF-8''");
  });
});
