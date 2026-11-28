/**
 * Photo pipeline (docs/MEDIA.md): decode (EXIF orientation applied exactly once) -> resize to <= 1600 px -> JPEG q0.8 (the canvas
 * re-encode drops EXIF/GPS) -> 32 px thumbnail + average colour. One photo at a time; every bitmap/canvas is released in `finally`.
 * The pixel work goes through an `ImageBackend` so it runs on OffscreenCanvas in a worker, on a DOM canvas, or against a fake in tests.
 */
import { toB64 } from './b64';
import { isJpeg, readJpegInfo, withExif } from './exif';
import { fitWithin, orientTransform } from './orient';

export const MAX_SIDE = 1600;
export const JPEG_QUALITY = 0.8;
export const THUMB_SIDE = 32;
/** base64 length cap for the thumbnail inside the message */
export const THUMB_MAX_B64 = 2000;
/** refuse decoding absurd images (memory): 120 megapixels */
export const MAX_PIXELS = 120_000_000;

export interface Bitmap {
  width: number;
  height: number;
  close(): void;
}
export interface Ctx2D {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  drawImage(src: Bitmap | Surface, dx: number, dy: number, dw?: number, dh?: number): void;
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
}
export interface Surface {
  readonly width: number;
  readonly height: number;
  ctx: Ctx2D;
  toJpeg(quality: number): Promise<Blob>;
  /** RGB of a 1x1 surface */
  rgb(): [number, number, number];
  /** frees the backing store (width = height = 0) */
  release(): void;
}
export interface ImageBackend {
  decode(file: Blob, orientation: 'from-image' | 'none'): Promise<Bitmap>;
  surface(w: number, h: number): Surface;
}

export interface PhotoResult {
  blob: Blob;
  mime: 'image/jpeg';
  w: number;
  h: number;
  /** standard base64 of a <= 32 px JPEG */
  thumb: string;
  /** 6 hex digits */
  bg: string;
  originalSize: number;
}

export class ImageError extends Error {
  constructor(readonly code: 'undecodable' | 'too_large') {
    super(code);
  }
}

let honors: Promise<boolean> | undefined;
/** Does createImageBitmap(..., 'from-image') apply EXIF orientation in this browser? Decided once with a generated 2x1 JPEG tagged orientation 6. */
export function honorsExifOrientation(b: ImageBackend): Promise<boolean> {
  honors ??= (async () => {
    const s = b.surface(2, 1);
    try {
      s.ctx.fillStyle = '#888';
      s.ctx.fillRect(0, 0, 2, 1);
      const probe = new Blob([withExif(new Uint8Array(await (await s.toJpeg(0.9)).arrayBuffer()), 6)], { type: 'image/jpeg' });
      const bm = await b.decode(probe, 'from-image');
      const ok = bm.width === 1 && bm.height === 2;
      bm.close();
      return ok;
    } catch {
      return true; // cannot tell: trust the browser (a wrong guess would double-rotate)
    } finally {
      s.release();
    }
  })();
  return honors;
}
export const resetProbeForTests = (): void => {
  honors = undefined;
};

async function readHead(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
}

/** Decodes with the orientation applied once. Returns the bitmap in its RAW layout plus the orientation we still have to apply. */
async function decodeUpright(file: Blob, b: ImageBackend): Promise<{ bm: Bitmap; manual: number }> {
  const head = await readHead(file);
  const info = isJpeg(head) ? readJpegInfo(head) : null;
  const bm = await b.decode(file, 'from-image').catch(() => {
    throw new ImageError('undecodable');
  });
  if (!info || info.orientation === 1) return { bm, manual: 1 };
  const o = info.orientation;
  if (o >= 5 && info.width && info.height) {
    // dimensions give it away: the browser rotated iff the bitmap is the swapped size
    const rotated = bm.width === info.height && bm.height === info.width;
    return { bm, manual: rotated ? 1 : o };
  }
  return { bm, manual: (await honorsExifOrientation(b)) ? 1 : o };
}

async function encodeThumb(from: Surface, outW: number, outH: number, b: ImageBackend): Promise<{ thumb: string; bg: string }> {
  const bgS = b.surface(1, 1);
  let bg: string;
  try {
    bgS.ctx.imageSmoothingQuality = 'high';
    bgS.ctx.drawImage(from, 0, 0, 1, 1);
    bg = bgS
      .rgb()
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('');
  } finally {
    bgS.release();
  }
  for (const side of [THUMB_SIDE, 24, 16]) {
    const f = fitWithin(outW, outH, side);
    const s = b.surface(f.w, f.h);
    try {
      s.ctx.imageSmoothingQuality = 'high';
      s.ctx.drawImage(from, 0, 0, f.w, f.h);
      for (const q of [0.55, 0.4, 0.28]) {
        const bytes = new Uint8Array(await (await s.toJpeg(q)).arrayBuffer());
        const text = toB64(bytes);
        if (text.length <= THUMB_MAX_B64) return { thumb: text, bg };
      }
    } finally {
      s.release();
    }
  }
  return { thumb: '', bg };
}

/** Compress one photo. Throws ImageError('undecodable'|'too_large') (e.g. HEIC the browser cannot decode). */
export async function processPhoto(file: Blob, b: ImageBackend, opts: { maxSide?: number; quality?: number } = {}): Promise<PhotoResult> {
  const maxSide = opts.maxSide ?? MAX_SIDE;
  const { bm, manual } = await decodeUpright(file, b);
  let out: Surface | undefined;
  try {
    if (bm.width * bm.height > MAX_PIXELS) throw new ImageError('too_large');
    const tr = orientTransform(manual, bm.width, bm.height);
    const fit = fitWithin(tr.outW, tr.outH, maxSide);
    // Step down by halves when shrinking a lot: single-step drawImage aliases on some engines (WebKit) and a half-size intermediate is cheap.
    let src: Bitmap | Surface = bm;
    let transform = tr.m;
    let temp: Surface | undefined;
    let outFinalW = tr.outW;
    let outFinalH = tr.outH;
    if (fit.scale < 0.5) {
      // first pass: orient + scale to at most 2x the target
      const k = Math.min(1, (2 * maxSide) / Math.max(tr.outW, tr.outH));
      if (k < 1) {
        const w1 = Math.max(1, Math.round(tr.outW * k));
        const h1 = Math.max(1, Math.round(tr.outH * k));
        temp = b.surface(w1, h1);
        temp.ctx.imageSmoothingQuality = 'high';
        temp.ctx.setTransform(tr.m[0] * k, tr.m[1] * k, tr.m[2] * k, tr.m[3] * k, tr.m[4] * k, tr.m[5] * k);
        temp.ctx.drawImage(bm, 0, 0);
        src = temp;
        transform = [1, 0, 0, 1, 0, 0];
        outFinalW = w1;
        outFinalH = h1;
      }
    }
    try {
      out = b.surface(fit.w, fit.h);
      out.ctx.imageSmoothingQuality = 'high';
      out.ctx.setTransform(1, 0, 0, 1, 0, 0);
      out.ctx.fillStyle = '#ffffff'; // transparent PNG/WebP must not turn black in JPEG
      out.ctx.fillRect(0, 0, fit.w, fit.h);
      const sx = fit.w / (temp ? outFinalW : tr.outW);
      const sy = fit.h / (temp ? outFinalH : tr.outH);
      out.ctx.setTransform(transform[0] * sx, transform[1] * sy, transform[2] * sx, transform[3] * sy, transform[4] * sx, transform[5] * sy);
      out.ctx.drawImage(src, 0, 0);
    } finally {
      temp?.release();
    }
    bm.close();
    const blob = await out.toJpeg(opts.quality ?? JPEG_QUALITY);
    const { thumb, bg } = await encodeThumb(out, fit.w, fit.h, b);
    return { blob, mime: 'image/jpeg', w: fit.w, h: fit.h, thumb, bg, originalSize: file.size };
  } finally {
    bm.close(); // idempotent on every backend we use
    out?.release();
  }
}
