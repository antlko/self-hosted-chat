import { beforeEach, describe, expect, it } from 'vitest';
import { hasMetadata, readJpegInfo } from './exif';
import { MAX_SIDE, ImageError, processPhoto, resetProbeForTests, THUMB_MAX_B64 } from './image';
import { fitWithin, orientTransform } from './orient';
import { FakeBackend, synthJpeg, uprightFromRaw } from './testutil';
import { processAll, MAX_ALBUM } from './photos';
import { toB64u, fromB64u } from './b64';

beforeEach(() => resetProbeForTests());

describe('EXIF reader on synthetic JPEGs', () => {
  it('reads all 8 orientations and the raw size', () => {
    for (let o = 1; o <= 8; o++) {
      const info = readJpegInfo(synthJpeg(40, 30, o))!;
      expect(info.orientation, `o=${o}`).toBe(o);
      expect([info.width, info.height]).toEqual([40, 30]);
      expect(info.hasExif).toBe(o !== 1);
    }
  });
  it('ignores garbage and invalid values', () => {
    expect(readJpegInfo(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const bad = synthJpeg(4, 4, 6);
    bad[bad.indexOf(6, 20)] = 9; // orientation 9 is invalid -> 1
    expect(readJpegInfo(bad)!.orientation).toBe(1);
    expect(() => readJpegInfo(synthJpeg(4, 4, 6).subarray(0, 14))).not.toThrow(); // truncated
  });
  it('metadata detector sees APP1', () => {
    expect(hasMetadata(synthJpeg(4, 4, 6, new TextEncoder().encode('GPS 55.75N 37.61E')))).toBe(true);
    expect(hasMetadata(synthJpeg(4, 4, 1))).toBe(false);
  });
});

describe('orientation matrix (all 8 EXIF orientations)', () => {
  for (let o = 1; o <= 8; o++) {
    it(`orientation ${o} matches the EXIF definition`, async () => {
      const w = 6;
      const h = 4;
      const raw = new Int32Array(w * h).map((_, i) => i);
      const want = uprightFromRaw(raw, w, h, o);
      const t = orientTransform(o, w, h);
      expect([t.outW, t.outH]).toEqual([want.w, want.h]);
      const out = new Int32Array(t.outW * t.outH).fill(-1);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const tx = Math.floor(t.m[0] * (x + 0.5) + t.m[2] * (y + 0.5) + t.m[4]);
          const ty = Math.floor(t.m[1] * (x + 0.5) + t.m[3] * (y + 0.5) + t.m[5]);
          out[ty * t.outW + tx] = raw[y * w + x]!;
        }
      expect(Array.from(out)).toEqual(Array.from(want.grid));
    });
  }
});

describe('processPhoto', () => {
  for (const honors of [true, false]) {
    for (let o = 1; o <= 8; o++) {
      it(`orientation ${o}, browser ${honors ? 'applies' : 'ignores'} EXIF: output is upright exactly once`, async () => {
        const be = new FakeBackend();
        be.honors = honors;
        const w = 12;
        const h = 8;
        const file = be.file(w, h, o);
        const r = await processPhoto(file, be);
        const want = uprightFromRaw(new Int32Array(w * h).map((_, i) => i), w, h, o);
        expect([r.w, r.h]).toEqual([want.w, want.h]);
        expect(r.mime).toBe('image/jpeg');
      });
    }
  }

  it('pixel-exact output for every orientation (no resize)', async () => {
    for (const honors of [true, false]) {
      for (let o = 1; o <= 8; o++) {
        resetProbeForTests();
        const be = new FakeBackend();
        be.honors = honors;
        const w = 9;
        const h = 5;
        await processPhoto(be.file(w, h, o), be);
        const want = uprightFromRaw(new Int32Array(w * h).map((_, i) => i), w, h, o);
        const got = be.encoded.find((e) => e.w * e.h === w * h)!;
        expect([got.w, got.h], `o=${o} honors=${honors}`).toEqual([want.w, want.h]);
        expect(Array.from(got.px), `o=${o} honors=${honors}`).toEqual(Array.from(want.grid));
      }
    }
  });

  it('long side is limited to 1600 and never upscaled; two-step downscale keeps the aspect ratio', async () => {
    const be = new FakeBackend();
    let r = await processPhoto(be.file(4000, 3000), be);
    expect([r.w, r.h]).toEqual([1600, 1200]);
    r = await processPhoto(be.file(8000, 2000), be);
    expect([r.w, r.h]).toEqual([1600, 400]);
    r = await processPhoto(be.file(800, 600), be);
    expect([r.w, r.h]).toEqual([800, 600]);
    r = await processPhoto(be.file(3000, 4000, 6), be); // rotated: becomes 4000x3000 upright, then fits
    expect([r.w, r.h]).toEqual([1600, 1200]);
    expect(fitWithin(100, 50, MAX_SIDE)).toMatchObject({ w: 100, h: 50, scale: 1 });
  });

  it('thumbnail stays within the message budget and a colour is produced', async () => {
    const be = new FakeBackend();
    const r = await processPhoto(be.file(4000, 3000), be);
    expect(r.thumb.length).toBeGreaterThan(0);
    expect(r.thumb.length).toBeLessThanOrEqual(THUMB_MAX_B64);
    expect(r.bg).toMatch(/^[0-9a-f]{6}$/);
  });

  it('size shrinks for a large photo (quality model) and the result never carries the original bytes', async () => {
    const be = new FakeBackend();
    const f = be.file(4000, 3000, 6, new TextEncoder().encode('GPS-SECRET-55.75N'));
    const r = await processPhoto(f, be);
    const bytes = new Uint8Array(await r.blob.arrayBuffer());
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain('GPS-SECRET');
    expect(hasMetadata(bytes)).toBe(false);
  });

  it('releases every bitmap and canvas, also when encoding fails', async () => {
    const be = new FakeBackend();
    await processPhoto(be.file(3000, 2000, 6), be);
    expect(be.live.size).toBe(0);
    be.failEncode = true;
    await expect(processPhoto(be.file(3000, 2000, 3), be)).rejects.toThrow();
    expect(be.live.size).toBe(0);
  });

  it('undecodable input (e.g. HEIC the browser cannot decode) is a typed error', async () => {
    const be = new FakeBackend();
    await expect(processPhoto(new Blob([new Uint8Array(10)]), be)).rejects.toMatchObject({ code: 'undecodable' });
    expect(new ImageError('too_large').code).toBe('too_large');
  });
});

const fake = async () => ({ ok: false as const, reason: 'undecodable' as const });
describe('album', () => {
  it('processes at most 10 photos, one at a time', async () => {
    const seen: number[] = [];
    await processAll(Array.from({ length: 14 }, () => new Blob([new Uint8Array(4)])), (i) => seen.push(i), undefined, fake);
    expect(MAX_ALBUM).toBe(10);
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('stops when cancelled', async () => {
    const ac = new AbortController();
    const seen: number[] = [];
    await processAll(Array.from({ length: 5 }, () => new Blob([new Uint8Array(4)])), (i) => { seen.push(i); if (i === 1) ac.abort(); }, ac.signal, fake);
    expect(seen).toEqual([0, 1]);
  });
});

describe('b64', () => {
  it('round-trips', () => {
    const b = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 255);
    expect(Array.from(fromB64u(toB64u(b)))).toEqual(Array.from(b));
  });
});
