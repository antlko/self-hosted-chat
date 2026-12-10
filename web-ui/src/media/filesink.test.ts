import { describe, expect, it, vi } from 'vitest';
import { MediaError } from './errors';
import { BLOB_MAX, batched, openSaveSink, type SaveSink } from './filesink';

const bytes = (n: number, v = 1): Uint8Array => new Uint8Array(n).fill(v);

describe('openSaveSink', () => {
  it('uses the file picker when there is one, writes as it goes and closes', async () => {
    const writes: number[] = [];
    const w = { write: vi.fn(async (d: Uint8Array) => void writes.push(d.length)), close: vi.fn(async () => undefined), abort: vi.fn(async () => undefined) };
    const picker = vi.fn(async () => ({ createWritable: async () => w }));
    const s = await openSaveSink('a.bin', 10, { picker });
    expect(s.kind).toBe('fs');
    await s.write(bytes(4));
    await s.write(bytes(6));
    await s.close();
    expect(picker).toHaveBeenCalledWith({ suggestedName: 'a.bin' });
    expect(writes).toEqual([4, 6]);
    expect(w.close).toHaveBeenCalled();
  });

  it('a cancelled picker is a cancel, not a fallback', async () => {
    const picker = async () => {
      throw Object.assign(new Error('x'), { name: 'AbortError' });
    };
    await expect(openSaveSink('a', 1, { picker })).rejects.toMatchObject({ code: 'canceled' });
  });

  it('without picker or worker: small files go through a Blob, huge ones are refused', async () => {
    const saved: { blob: Blob; name: string }[] = [];
    const save = (blob: Blob, name: string) => void saved.push({ blob, name });
    const s = await openSaveSink('b.bin', 8, { save });
    expect(s.kind).toBe('blob');
    await s.write(bytes(5));
    await s.write(bytes(3));
    await s.close();
    expect(saved[0]!.blob.size).toBe(8);
    await expect(openSaveSink('c', BLOB_MAX + 1, { save, coarse: true })).rejects.toBeInstanceOf(MediaError);
    await expect(openSaveSink('c', BLOB_MAX + 1, { save, coarse: true })).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('service worker route: registers, navigates once ready, writes one chunk per pull, ends', async () => {
    const got: unknown[] = [];
    let port: MessagePort | null = null;
    const nav = vi.fn();
    const sw = {
      controller: {
        postMessage: (m: { type: string }, t: Transferable[]) => {
          expect(m.type).toBe('dl-open');
          port = t[0] as MessagePort;
          port.onmessage = (e) => got.push(e.data);
          port.postMessage({ t: 'ready' });
        },
      },
    };
    const p = openSaveSink('d.bin', 6, { sw, navigate: nav, id: () => 'abcdefgh12345678' });
    await vi.waitFor(() => expect(nav).toHaveBeenCalledWith('/_dl/abcdefgh12345678'));
    port!.postMessage({ t: 'pull' });
    const s = await p;
    expect(s.kind).toBe('sw');
    await s.write(bytes(6));
    await s.close();
    await vi.waitFor(() => expect(got.some((x) => (x as { t: string }).t === 'end')).toBe(true));
    expect(got.filter((x) => (x as { t: string }).t === 'chunk')).toHaveLength(1);
  });

  it('a worker that never asks for data falls back (no hang)', async () => {
    const sw = { controller: { postMessage: (_m: unknown, t: Transferable[]) => (t[0] as MessagePort).postMessage({ t: 'ready' }) } };
    const save = vi.fn();
    const s = await openSaveSink('e', 4, { sw, navigate: () => undefined, id: () => 'abcdefgh12345678', save, startMs: 30 });
    expect(s.kind).toBe('blob');
  });
});

describe('batched', () => {
  it('joins small writes into larger ones and flushes the rest on close', async () => {
    const sizes: number[] = [];
    const inner: SaveSink = { kind: 'sw', write: async (c) => void sizes.push(c.length), close: async () => undefined, abort: async () => undefined };
    const b = batched(inner, 10);
    for (let i = 0; i < 5; i++) await b.write(bytes(4));
    await b.close();
    expect(sizes).toEqual([12, 8]);
  });
});
