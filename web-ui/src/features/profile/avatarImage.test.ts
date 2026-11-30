import { afterEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_MAX_B64, isValidAvatar } from '../../engine/body';
import { AvatarError, DECODE_SHORT_SIDE, MAX_PIXELS, cropSquare, decodeImage, decodeSize, exifOrientation, fitAvatar, jpegMarkers, sniffSize, stripJpegMetadata, toBase64 } from './avatarImage';

const seg = (marker: number, payload: number[]): number[] => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const SCAN = [0x12, 0x34, 0xff, 0x00, 0x56, 0x78]; // entropy data incl. a stuffed FF 00
/** A structurally valid JPEG with EXIF (GPS), XMP, ICC, a comment and a maker-note APP15 in front of the real segments. */
function jpegWithMetadata(): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    ...seg(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xe1, [...ascii('Exif'), 0, 0, ...ascii('GPSLatitude 52.5200 N SECRET-GPS-7731')]),
    ...seg(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta SECRET-XMP/>')),
    ...seg(0xe2, [...ascii('ICC_PROFILE'), 0, 1, 1]),
    ...seg(0xed, ascii('Photoshop 3.0 SECRET-IPTC')),
    ...seg(0xef, ascii('maker')),
    ...seg(0xfe, ascii('SECRET-COMMENT')),
    ...seg(0xdb, [0, ...new Array(64).fill(8)]),
    ...seg(0xc0, [8, 0, 128, 0, 128, 1, 1, 0x11, 0]),
    ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
    ...SCAN,
    0xff, 0xd9,
  ]);
}

describe('stripJpegMetadata', () => {
  it('removes EXIF/GPS, XMP, ICC, IPTC, maker notes and comments; keeps JFIF, tables, frame and scan intact', () => {
    const src = jpegWithMetadata();
    expect(jpegMarkers(src).filter((m) => (m >= 0xe1 && m <= 0xef) || m === 0xfe).length).toBe(6);
    const out = stripJpegMetadata(src);
    const markers = jpegMarkers(out);
    expect(markers).toEqual([0xe0, 0xdb, 0xc0, 0xda]); // no APP1..APP15, no COM
    const text = String.fromCharCode(...out);
    for (const s of ['Exif', 'GPS', 'SECRET', 'xmpmeta', 'ICC_PROFILE', 'Photoshop', 'maker']) expect(text).not.toContain(s);
    expect([...out.subarray(out.length - 8)]).toEqual([...SCAN, 0xff, 0xd9]); // scan data untouched
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(isValidAvatar(toBase64(out))).toBe(true);
  });
  it('is the identity for a clean file and refuses non-JPEG / truncated input', () => {
    const clean = stripJpegMetadata(jpegWithMetadata());
    expect([...stripJpegMetadata(clean)]).toEqual([...clean]);
    expect(() => stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toThrow(AvatarError);
    expect(() => stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x20, 1, 2]))).toThrow(AvatarError);
  });
});

describe('fitAvatar (quality loop under the 24,000 character cap)', () => {
  const jpegOfSize = (n: number): Uint8Array => {
    const b = jpegWithMetadata();
    const pad = new Uint8Array(Math.max(0, n - b.length)).fill(0x41);
    // grow the scan data (no 0xFF inside) before EOI
    return new Uint8Array([...b.subarray(0, b.length - 2), ...pad, 0xff, 0xd9]);
  };
  it('lowers the quality until the base64 fits, and returns metadata-free valid output', async () => {
    const tried: number[] = [];
    const out = await fitAvatar(async (q) => {
      tried.push(q);
      return jpegOfSize(q > 0.5 ? 40_000 : 12_000);
    });
    expect(tried[0]).toBe(0.85);
    expect(tried.length).toBeGreaterThan(1);
    expect(out.length).toBeLessThanOrEqual(AVATAR_MAX_B64);
    expect(isValidAvatar(out)).toBe(true);
    expect(atob(out)).not.toContain('SECRET');
  });
  it('fails with too-large when even the lowest quality does not fit', async () => {
    await expect(fitAvatar(async () => jpegOfSize(40_000))).rejects.toMatchObject({ code: 'too-large' });
  });
  it('refuses an encoder that did not produce a JPEG (e.g. a browser that silently returns PNG)', async () => {
    await expect(fitAvatar(async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]))).rejects.toMatchObject({ code: 'encode' });
  });
});

describe('sniffSize (reject huge pictures before decoding)', () => {
  it('reads JPEG, PNG, GIF and WebP headers', () => {
    expect(sniffSize(new Uint8Array([0xff, 0xd8, ...seg(0xe0, new Array(14).fill(0)), ...seg(0xc0, [8, 0x13, 0x88, 0x0f, 0xa0, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])]))).toEqual({ w: 4000, h: 5000 });
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x27, 0x10, 0, 0, 0x4e, 0x20]);
    expect(sniffSize(png)).toEqual({ w: 10000, h: 20000 });
    expect(sniffSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00, 0, 0]))).toEqual({ w: 320, h: 240 });
    const webp = new Uint8Array(32);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 0x0f, 0x00, 0x00, 0x07, 0x00, 0x00]);
    expect(sniffSize(webp)).toEqual({ w: 16, h: 8 });
  });
  it('returns null for unknown or truncated data', () => {
    expect(sniffSize(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(sniffSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4]))).toBeNull();
  });
});

describe('decodeImage rejects before decoding', () => {
  it('non-images and empty files', async () => {
    await expect(decodeImage(new Blob(['hello'], { type: 'text/plain' }))).rejects.toMatchObject({ code: 'not-image' });
    await expect(decodeImage(new Blob([], { type: 'image/png' }))).rejects.toMatchObject({ code: 'not-image' });
  });
  it('a picture whose header claims more than the pixel limit', async () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20]); // 20000 x 20000
    expect(20000 * 20000).toBeGreaterThan(MAX_PIXELS);
    await expect(decodeImage(new Blob([png], { type: 'image/png' }))).rejects.toMatchObject({ code: 'too-large' });
  });
  it('a corrupt picture surfaces as a decode error (no createImageBitmap here = same calm path)', async () => {
    await expect(decodeImage(new Blob([new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8, 9])], { type: 'image/jpeg' }))).rejects.toBeInstanceOf(AvatarError);
  });
});

describe('cropSquare', () => {
  it('zoom 1 is the centred square of the shorter side; panning is clamped inside the picture', () => {
    expect(cropSquare(400, 200, { zoom: 1, cx: 0.5, cy: 0.5 })).toEqual({ sx: 100, sy: 0, side: 200 });
    expect(cropSquare(400, 200, { zoom: 1, cx: 0, cy: 0 })).toEqual({ sx: 0, sy: 0, side: 200 });
    expect(cropSquare(400, 200, { zoom: 2, cx: 5, cy: -5 })).toEqual({ sx: 300, sy: 0, side: 100 });
  });
  it('bad numbers fall back to the centre / zoom 1', () => {
    expect(cropSquare(100, 100, { zoom: Number.NaN, cx: Number.NaN, cy: 0.5 })).toEqual({ sx: 0, sy: 0, side: 100 });
    expect(cropSquare(100, 100, { zoom: 99, cx: 0.5, cy: 0.5 }).side).toBe(25);
  });
});

/** A JPEG head with an EXIF orientation tag and a frame of w x h. */
function jpegWithOrientation(o: number, w: number, h: number, le = false): Uint8Array {
  const w16 = (v: number): number[] => (le ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const w32 = (v: number): number[] => (le ? [v & 255, (v >> 8) & 255, 0, 0] : [0, 0, v >> 8, v & 255]);
  const tiff = [...(le ? [0x49, 0x49, 0x2a, 0] : [0x4d, 0x4d, 0, 0x2a]), ...w32(8), ...w16(1), ...w16(0x0112), ...w16(3), ...w32(1), ...w16(o), 0, 0, ...w32(0)];
  return new Uint8Array([0xff, 0xd8, ...seg(0xe1, [...ascii('Exif'), 0, 0, ...tiff]), ...seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]), ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]), 1, 2, 0xff, 0xd9]);
}

describe('sniffSize: BMP, AVIF and HEIC', () => {
  it('reads BMP (also top-down = negative height) and the largest ispe of an ISO BMFF file', () => {
    const bmp = new Uint8Array(30);
    bmp.set([0x42, 0x4d]);
    bmp.set([0x40, 0x1f, 0, 0], 18); // 8000
    bmp.set([0xc0, 0xe0, 0xff, 0xff], 22); // -8000
    expect(sniffSize(bmp)).toEqual({ w: 8000, h: 8000 });
    const avif = new Uint8Array(80);
    avif.set([0, 0, 0, 0x18, ...ascii('ftypavif')]);
    avif.set([...ascii('ispe'), 0, 0, 0, 0, 0, 0, 0x01, 0x00, 0, 0, 0x01, 0x00], 30); // 256 x 256 (thumbnail)
    avif.set([...ascii('ispe'), 0, 0, 0, 0, 0, 0, 0x1f, 0x40, 0, 0, 0x17, 0x70], 50); // 8000 x 6000
    expect(sniffSize(avif)).toEqual({ w: 8000, h: 6000 });
    expect(sniffSize(new Uint8Array([0, 0, 0, 0x18, ...ascii('ftypavif'), ...new Array(30).fill(0)]))).toBeNull();
  });
});

describe('exifOrientation and decodeSize', () => {
  it('reads the orientation of big- and little-endian EXIF; 1 when absent or odd', () => {
    for (const le of [false, true]) for (const o of [1, 3, 6, 8]) expect(exifOrientation(jpegWithOrientation(o, 10, 10, le))).toBe(o);
    expect(exifOrientation(jpegWithMetadata())).toBe(1);
    expect(exifOrientation(new Uint8Array([1, 2, 3]))).toBe(1);
    expect(exifOrientation(jpegWithOrientation(9, 10, 10))).toBe(1);
  });
  it('brings the short side down to the decode size, keeps the aspect, never upscales, leaves rotated pictures alone', () => {
    expect(decodeSize({ w: 8000, h: 6000 })).toEqual({ resizeWidth: Math.round((8000 * DECODE_SHORT_SIDE) / 6000), resizeHeight: DECODE_SHORT_SIDE });
    expect(decodeSize({ w: 600, h: 4000 })).toEqual({ resizeWidth: DECODE_SHORT_SIDE, resizeHeight: Math.round((4000 * DECODE_SHORT_SIDE) / 600) });
    expect(decodeSize({ w: 500, h: 9000 })).toBeNull();
    expect(decodeSize({ w: 1024, h: 1024 }, 3)).toEqual({ resizeWidth: 512, resizeHeight: 512 });
    expect(decodeSize({ w: 8000, h: 6000 }, 6)).toBeNull();
    expect(decodeSize(null)).toBeNull();
  });
});

describe('decodeImage asks the decoder for a reduced size', () => {
  afterEach(() => vi.unstubAllGlobals());
  const png = (w: number, h: number): Blob => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, w >> 24, (w >> 16) & 255, (w >> 8) & 255, w & 255, h >> 24, (h >> 16) & 255, (h >> 8) & 255, h & 255]);
    return new Blob([b], { type: 'image/png' });
  };
  it('a big picture is decoded at the reduced size; a small one as is; an unknown format as is (checked after decoding)', async () => {
    const cib = vi.fn<(f: Blob, o?: object) => Promise<unknown>>(async () => ({ width: 10, height: 10, close: () => undefined }));
    vi.stubGlobal('createImageBitmap', cib);
    await decodeImage(png(6000, 4000));
    expect(cib.mock.calls[0]![1]).toMatchObject({ imageOrientation: 'from-image', resizeWidth: 768, resizeHeight: 512, resizeQuality: 'medium' });
    await decodeImage(png(300, 200));
    expect(cib.mock.calls[1]![1]).toEqual({ imageOrientation: 'from-image' });
    await decodeImage(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])], { type: 'image/x-unknown' }));
    expect(cib.mock.calls[2]![1]).toEqual({ imageOrientation: 'from-image' });
  });
  it('the pixel limit still applies after decoding (unknown header)', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 10_000, height: 10_000, close: () => undefined }));
    await expect(decodeImage(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: 'image/x-unknown' }))).rejects.toMatchObject({ code: 'too-large' });
  });
});
