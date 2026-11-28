/** Test helpers (not shipped: only imported by *.test.ts): synthetic JPEGs and a pixel-exact fake image backend. */
import { readJpegInfo, withExif } from './exif';
import type { Bitmap, Ctx2D, ImageBackend, Surface } from './image';

/** A structurally valid JPEG header (SOI, DQT stub, SOF0 w x h, SOS, EOI) - enough for the header readers. */
export function synthJpeg(w: number, h: number, orientation = 1, extra?: Uint8Array): Uint8Array<ArrayBuffer> {
  const sof = [0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0];
  const sos = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0x34, 0xff, 0xd9];
  const base = new Uint8Array([0xff, 0xd8, ...sof, ...sos]);
  return orientation === 1 && !extra ? base : withExif(base, orientation, extra);
}

/** Pixel grid bitmap: value = y * w + x (raw, stored layout). */
export interface GridBitmap extends Bitmap {
  grid: Int32Array;
  closed: boolean;
}

export class FakeBackend implements ImageBackend {
  live = new Set<unknown>();
  created = 0;
  failEncode = false;
  /** whether decode('from-image') rotates according to the EXIF orientation of the file */
  honors = true;
  decodeCalls: string[] = [];
  /** snapshots of every surface at encode time (first = the main output) */
  encoded: { w: number; h: number; px: Int32Array }[] = [];
  file(w: number, h: number, o = 1, extra?: Uint8Array): Blob {
    return new Blob([synthJpeg(w, h, o, extra)], { type: 'image/jpeg' });
  }

  async decode(file: Blob, orientation: 'from-image' | 'none'): Promise<Bitmap> {
    this.decodeCalls.push(orientation);
    const info = readJpegInfo(new Uint8Array(await file.arrayBuffer()));
    if (!info || !info.width) throw new Error('undecodable');
    const f = { w: info.width, h: info.height, o: info.orientation };
    const grid = new Int32Array(f.w * f.h).map((_, i) => i);
    let bm: GridBitmap = { width: f.w, height: f.h, grid, closed: false, close() { this.closed = true; this.grid = new Int32Array(0); } };
    if (this.honors && orientation === 'from-image' && f.o > 1) {
      // the browser applies EXIF itself: produce the upright bitmap through the reference mapping
      const up = uprightFromRaw(grid, f.w, f.h, f.o);
      bm = { width: up.w, height: up.h, grid: up.grid, closed: false, close() { this.closed = true; this.grid = new Int32Array(0); } };
    }
    this.live.add(bm);
    const orig = bm.close.bind(bm);
    bm.close = () => {
      orig();
      this.live.delete(bm);
    };
    return bm;
  }

  surface(w: number, h: number): Surface {
    this.created++;
    const failing = () => this.failEncode;
    const record = (e: { w: number; h: number; px: Int32Array }) => this.encoded.push(e);
    const forget = (x: unknown) => this.live.delete(x);
    let W = w;
    let H = h;
    let px = new Int32Array(w * h).fill(-1);
    let m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
    const ctx: Ctx2D = {
      setTransform: (a, b, c, d, e, f) => (m = [a, b, c, d, e, f]),
      drawImage: (src, dx, dy, dw, dh) => {
        const g = src as unknown as { grid?: Int32Array; px?: Int32Array; width: number; height: number };
        const data = g.grid ?? g.px!;
        const sw = g.width;
        const sh = g.height;
        const kx = dw !== undefined ? dw / sw : 1;
        const ky = dh !== undefined ? dh / sh : 1;
        for (let y = 0; y < sh; y++)
          for (let x = 0; x < sw; x++) {
            const X = dx + (x + 0.5) * kx;
            const Y = dy + (y + 0.5) * ky;
            const tx = Math.floor(m[0] * X + m[2] * Y + m[4]);
            const ty = Math.floor(m[1] * X + m[3] * Y + m[5]);
            if (tx >= 0 && tx < W && ty >= 0 && ty < H) px[ty * W + tx] = data[y * sw + x]!;
          }
      },
      fillStyle: '#000',
      fillRect: () => undefined,
      imageSmoothingQuality: 'low',
    };
    const surf = {
      get width() { return W; },
      get height() { return H; },
      get px() { return px; },
      ctx,
      async toJpeg(q: number) {
        if (failing()) throw new Error('encode failed');
        record({ w: W, h: H, px: px.slice() });
        // size model: proportional to pixels, shrinks with quality; tiny thumbs stay small
        const head = synthJpeg(W, H);
        return new Blob([head, new Uint8Array(Math.max(0, Math.round(W * H * q * 0.4) - head.length))], { type: 'image/jpeg' });
      },
      rgb: () => [10, 20, 30] as [number, number, number],
      release() { W = 0; H = 0; px = new Int32Array(0); forget(surf); },
    };
    this.live.add(surf);
    return surf as unknown as Surface;
  }
}

/** Reference upright image for a raw grid: defined by the EXIF table (where row 0 / column 0 end up), independent of orient.ts. */
export function uprightFromRaw(raw: Int32Array, w: number, h: number, o: number): { grid: Int32Array; w: number; h: number } {
  const swap = o >= 5;
  const W = swap ? h : w;
  const H = swap ? w : h;
  const out = new Int32Array(W * H);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // visual position (vx, vy) of stored pixel (x = column, y = row)
      let vx: number;
      let vy: number;
      switch (o) {
        case 1: [vx, vy] = [x, y]; break;
        case 2: [vx, vy] = [w - 1 - x, y]; break; // row0 top, col0 right
        case 3: [vx, vy] = [w - 1 - x, h - 1 - y]; break; // row0 bottom, col0 right
        case 4: [vx, vy] = [x, h - 1 - y]; break; // row0 bottom, col0 left
        case 5: [vx, vy] = [y, x]; break; // row0 left, col0 top
        case 6: [vx, vy] = [h - 1 - y, x]; break; // row0 right, col0 top
        case 7: [vx, vy] = [h - 1 - y, w - 1 - x]; break; // row0 right, col0 bottom
        default: [vx, vy] = [y, w - 1 - x]; break; // 8: row0 left, col0 bottom
      }
      out[vy * W + vx] = raw[y * w + x]!;
    }
  return { grid: out, w: W, h: H };
}
