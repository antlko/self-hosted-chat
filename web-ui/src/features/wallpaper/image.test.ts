import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AvatarError, MAX_FILE_BYTES, MAX_PIXELS, sniffSize } from '../profile/avatarImage';
import { fakeJpeg } from './jpeg.testutil';
import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE } from './model';
import { processPhoto } from './image';

/** A PNG header that declares a size (enough for sniffSize; the decoder is stubbed). */
function png(w: number, h: number): Blob {
  const b = new Uint8Array(64);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return new Blob([b as BlobPart], { type: 'image/png' });
}

let decodeCalls: { resizeWidth?: number; resizeHeight?: number }[];
let canvasDims: { w: number; h: number }[];
let jpegBytesFor: (q: number, scale: number) => number;

beforeEach(() => {
  decodeCalls = [];
  canvasDims = [];
  jpegBytesFor = () => 60_000;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (f: Blob, o: { resizeWidth?: number; resizeHeight?: number } = {}) => {
      decodeCalls.push(o);
      const sz = sniffSize(new Uint8Array(await f.slice(0, 64).arrayBuffer()))!;
      return { width: o.resizeWidth ?? sz.w, height: o.resizeHeight ?? sz.h, close: vi.fn() };
    }),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: vi.fn(), drawImage: vi.fn(), set fillStyle(_v: string) {}, set imageSmoothingQuality(_v: string) {} }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback, _t?: string, q?: number) {
    canvasDims.push({ w: this.width, h: this.height });
    const scale = this.width / (canvasDims[0]!.w || 1);
    cb(new Blob([fakeJpeg(this.width, this.height, jpegBytesFor(q ?? 0.8, scale)) as BlobPart], { type: 'image/jpeg' }));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('processPhoto (wallpaper photo, shared for both)', () => {
  it.each([
    ['4K', 3840, 2160, 1920, 1080],
    ['4K portrait', 2160, 3840, 1080, 1920],
    ['2K', 2560, 1440, 1920, 1080],
    ['a 12 MP phone photo', 4000, 3000, 1920, 1440],
  ])('%s input is decoded already reduced (never at full size) and ends <= 1920 px and <= 900 KB, as a JPEG without metadata', async (_n, w, h, ow, oh) => {
    const out = await processPhoto(png(w, h));
    expect(decodeCalls).toEqual([{ imageOrientation: 'from-image', resizeWidth: ow, resizeHeight: oh, resizeQuality: 'medium' }]); // resize at decode: no 4K bitmap in memory
    const sz = sniffSize(out)!;
    expect(Math.max(sz.w, sz.h)).toBeLessThanOrEqual(PHOTO_MAX_SIDE);
    expect(sz).toEqual({ w: ow, h: oh });
    expect(out.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    expect([out[0], out[1], out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });
  it('falls back to lower quality and then a smaller picture until it fits the byte cap', async () => {
    jpegBytesFor = (q, scale) => Math.round(q * scale * scale * 2_000_000);
    const out = await processPhoto(png(3840, 2160));
    expect(out.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    expect(canvasDims.length).toBeGreaterThan(1);
  });
  it('gives up (encode error) when nothing fits, instead of returning an oversized file', async () => {
    jpegBytesFor = () => PHOTO_MAX_BYTES * 2;
    await expect(processPhoto(png(3840, 2160))).rejects.toMatchObject({ code: 'encode' });
  });
  it('refuses too many pixels and too many file bytes BEFORE decoding anything', async () => {
    await expect(processPhoto(png(9000, 9000))).rejects.toMatchObject({ code: 'too-large' });
    expect(9000 * 9000).toBeGreaterThan(MAX_PIXELS);
    const big = new Blob(['x']);
    Object.defineProperty(big, 'size', { value: MAX_FILE_BYTES + 1 });
    await expect(processPhoto(big)).rejects.toBeInstanceOf(AvatarError);
    await expect(processPhoto(new Blob([]))).rejects.toMatchObject({ code: 'not-image' });
    expect(decodeCalls).toHaveLength(0);
  });
  it('a small picture is not upscaled', async () => {
    const out = await processPhoto(png(800, 600));
    expect(sniffSize(out)).toEqual({ w: 800, h: 600 });
    expect(decodeCalls).toEqual([{ imageOrientation: 'from-image' }]); // decoded as is, not shrunk to a 512 px short side
  });
});
