/**
 * Profile photo processing (client side, before anything is sent). Lazy chunk: only the editor imports it.
 * file -> decode (EXIF orientation applied) -> square crop -> 128x128 canvas -> JPEG (quality lowered until the base64 fits) -> metadata segments stripped -> base64.
 * The pure parts (size sniffing, crop geometry, JPEG segment walking, quality loop, base64) are unit-tested; canvas/decoding run in the browser (Playwright).
 */
import { AVATAR_MAX_B64, isValidAvatar } from '../../engine/body';

export const AVATAR_PX = 128;
/** Refuse pictures with more pixels than this (a 40 MP photo decodes to ~160 MB of RGBA). */
export const MAX_PIXELS = 40_000_000;
/** Refuse files larger than this before even reading them. */
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

export type AvatarErrorCode = 'not-image' | 'too-large' | 'decode' | 'encode';
export class AvatarError extends Error {
  constructor(readonly code: AvatarErrorCode, msg?: string) {
    super(msg ?? code);
  }
}

// ---- size sniffing (reject huge pictures before decoding them) -----------------------------------------------

/** Pixel size from the file header for JPEG / PNG / GIF / WebP / BMP / AVIF / HEIC; null = unknown format or truncated (checked again after decoding). */
export function sniffSize(b: Uint8Array): { w: number; h: number } | null {
  const u16 = (o: number): number => ((b[o] ?? 0) << 8) | (b[o + 1] ?? 0);
  const le16 = (o: number): number => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
  const u32 = (o: number): number => ((b[o] ?? 0) * 2 ** 24) + (((b[o + 1] ?? 0) << 16) | ((b[o + 2] ?? 0) << 8) | (b[o + 3] ?? 0));
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { w: u32(16), h: u32(20) };
  if (b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { w: le16(6), h: le16(8) };
  if (b.length > 30 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const kind = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (kind === 'VP8X') return { w: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), h: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
    if (kind === 'VP8L') return { w: 1 + (le16(21) & 0x3fff), h: 1 + (((le16(22) >> 6) | (b[24]! << 10)) & 0x3fff) };
    if (kind === 'VP8 ') return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    return null;
  }
  // BMP: 'BM', width and (signed, bottom-up = negative) height at 18 / 22
  if (b.length > 26 && b[0] === 0x42 && b[1] === 0x4d) {
    const s32 = (o: number): number => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) | ((b[o + 2] ?? 0) << 16) | ((b[o + 3] ?? 0) << 24);
    return { w: Math.abs(s32(18)), h: Math.abs(s32(22)) };
  }
  // AVIF / HEIC (ISO BMFF): 'ftyp' at 4, then the largest 'ispe' (image spatial extents) box in the first bytes
  if (b.length > 24 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    let best: { w: number; h: number } | null = null;
    for (let i = 8; i + 16 <= b.length; i++) {
      if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) {
        const w = u32(i + 8);
        const h = u32(i + 12);
        if (!best || w * h > best.w * best.h) best = { w, h };
      }
    }
    return best;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1]!;
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: u16(i + 5), w: u16(i + 7) };
      i += 2 + u16(i + 2);
    }
  }
  return null;
}

/** EXIF orientation (1..8) of a JPEG head; 1 when absent or unreadable. */
export function exifOrientation(b: Uint8Array): number {
  if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xda || m === 0xd9) return 1;
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10; // TIFF header
      const le = b[t] === 0x49;
      const u16 = (o: number): number => (le ? (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8) : ((b[o] ?? 0) << 8) | (b[o + 1] ?? 0));
      const u32 = (o: number): number => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
      const ifd = t + u32(t + 4);
      const n = u16(ifd);
      for (let k = 0; k < n && ifd + 2 + k * 12 + 12 <= b.length; k++) {
        const e = ifd + 2 + k * 12;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/** The decoded size is never needed beyond this on the short side: a 4x zoom of the crop still gives the 128 px output at full detail. */
export const DECODE_SHORT_SIDE = 512; // AVATAR_PX (128) x the largest zoom (4)

/**
 * Size to ask the decoder for, so a huge picture is never allocated at full size: the short side is brought down to DECODE_SHORT_SIDE with the
 * aspect kept (never upscaled). null = decode as is (small enough, size unknown, or a rotated EXIF orientation, where browsers differ on whether
 * resize dimensions refer to the stored or the rotated picture: a wrong guess would stretch it).
 */
export function decodeSize(sz: { w: number; h: number } | null, orientation = 1): { resizeWidth: number; resizeHeight: number } | null {
  if (!sz || orientation >= 5) return null;
  const short = Math.min(sz.w, sz.h);
  if (short <= DECODE_SHORT_SIDE) return null;
  const k = DECODE_SHORT_SIDE / short;
  return { resizeWidth: Math.max(1, Math.round(sz.w * k)), resizeHeight: Math.max(1, Math.round(sz.h * k)) };
}

// ---- crop geometry --------------------------------------------------------------------------------------------

export interface Crop {
  /** >= 1: how far the square is zoomed in (1 = the largest centred square). */
  zoom: number;
  /** Centre of the square as a fraction of the image (0..1 each), clamped so the square stays inside. */
  cx: number;
  cy: number;
}
export const MAX_ZOOM = 4;

/** The source square (in image pixels) a crop selects. */
export function cropSquare(w: number, h: number, crop: Crop): { sx: number; sy: number; side: number } {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, Number.isFinite(crop.zoom) ? crop.zoom : 1));
  const side = Math.min(w, h) / zoom;
  const clamp = (c: number, len: number): number => Math.min(Math.max(Number.isFinite(c) ? c * len : len / 2, side / 2), len - side / 2);
  return { sx: clamp(crop.cx, w) - side / 2, sy: clamp(crop.cy, h) - side / 2, side };
}

// ---- JPEG metadata -------------------------------------------------------------------------------------------

/** Marker bytes (second byte after FF) of the segments before the scan data, in order. Throws on a malformed file. */
export function jpegMarkers(b: Uint8Array): number[] {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new AvatarError('encode', 'not a JPEG');
  const out: number[] = [];
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) throw new AvatarError('encode', 'bad marker');
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    out.push(m);
    if (m === 0xda || m === 0xd9) return out;
    i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
  }
  throw new AvatarError('encode', 'truncated');
}

/** Keeps only what decoding needs: drops every APPn except APP0 (JFIF header) and every comment, so no EXIF/GPS/XMP/ICC/maker notes survive. */
export function stripJpegMetadata(b: Uint8Array): Uint8Array {
  jpegMarkers(b); // validates the structure
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  for (;;) {
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xda || m === 0xd9) {
      parts.push(b.subarray(i)); // scan data to the end (entropy coded, no metadata)
      break;
    }
    const len = 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    const drop = (m >= 0xe1 && m <= 0xef) || m === 0xfe;
    if (!drop) parts.push(b.subarray(i, i + len));
    i += len;
  }
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Lowers the JPEG quality until the base64 string fits the cap. `encode(q)` returns JPEG bytes for q in (0,1]. */
export async function fitAvatar(encode: (quality: number) => Promise<Uint8Array>, qualities: readonly number[] = [0.85, 0.75, 0.65, 0.55, 0.45, 0.35, 0.25, 0.15]): Promise<string> {
  for (const q of qualities) {
    const bytes = stripJpegMetadata(await encode(q));
    const s = toBase64(bytes);
    if (s.length <= AVATAR_MAX_B64) {
      if (!isValidAvatar(s)) throw new AvatarError('encode', 'encoder produced something that is not a JPEG');
      return s;
    }
  }
  throw new AvatarError('too-large');
}

// ---- browser parts -------------------------------------------------------------------------------------------

/** Decodes a picked file (EXIF orientation applied). The caller owns the bitmap and must close() it. */
export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  if (file.size === 0 || file.size > MAX_FILE_BYTES) throw new AvatarError(file.size ? 'too-large' : 'not-image');
  if (file.type && !file.type.startsWith('image/')) throw new AvatarError('not-image');
  const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const sz = sniffSize(head);
  if (sz && (sz.w < 1 || sz.h < 1 || sz.w * sz.h > MAX_PIXELS)) throw new AvatarError('too-large');
  let bmp: ImageBitmap;
  try {
    const rs = decodeSize(sz, exifOrientation(head));
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image', ...(rs ? { ...rs, resizeQuality: 'medium' as const } : {}) });
  } catch {
    throw new AvatarError('decode');
  }
  if (bmp.width * bmp.height > MAX_PIXELS) {
    bmp.close();
    throw new AvatarError('too-large');
  }
  return bmp;
}

/** Draws the cropped square of `src` into `canvas` (cover, white behind transparency). */
export function drawCrop(canvas: HTMLCanvasElement, src: ImageBitmap, crop: Crop, px: number): void {
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d');
  if (!g) throw new AvatarError('encode', 'no canvas');
  const { sx, sy, side } = cropSquare(src.width, src.height, crop);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, px, px);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, sx, sy, side, side, 0, 0, px, px);
}

/** The base64 JPEG (<= 24,000 chars, metadata-free) for a crop of `src`. */
export async function renderAvatar(src: ImageBitmap, crop: Crop): Promise<string> {
  const canvas = document.createElement('canvas');
  drawCrop(canvas, src, crop, AVATAR_PX);
  try {
    return await fitAvatar(
      (q) =>
        new Promise<Uint8Array>((res, rej) =>
          canvas.toBlob(
            (blob) => (blob && blob.type === 'image/jpeg' ? void blob.arrayBuffer().then((a) => res(new Uint8Array(a)), rej) : rej(new AvatarError('encode', 'no jpeg'))),
            'image/jpeg',
            q,
          ),
        ),
    );
  } finally {
    canvas.width = canvas.height = 0; // free the backing store
  }
}
