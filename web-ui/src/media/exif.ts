/** Minimal JPEG reader/writer for the EXIF orientation tag and the pixel size (SOF). Pure, no DOM. */
export interface JpegInfo {
  /** 1..8 (1 when absent or invalid) */
  orientation: number;
  /** raw (un-oriented) pixel size from the SOF marker; 0 when not found in the given bytes */
  width: number;
  height: number;
  /** true when any APP1/EXIF segment exists */
  hasExif: boolean;
}

export const isJpeg = (b: Uint8Array): boolean => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

function orientationFromTiff(b: Uint8Array, t: number, end: number): number {
  if (t + 8 > end) return 1;
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return 1;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o: number) => dv.getUint16(o, le);
  const u32 = (o: number) => dv.getUint32(o, le);
  if (u16(t + 2) !== 42) return 1;
  const ifd = t + u32(t + 4);
  if (ifd < t + 8 || ifd + 2 > end) return 1;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) return 1;
    if (u16(e) === 0x0112) {
      const type = u16(e + 2);
      const v = type === 3 ? u16(e + 8) : type === 1 ? b[e + 8]! : 0;
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

/** Reads EXIF orientation and SOF dimensions from the first bytes of a JPEG (the first 256 KiB are plenty). */
export function readJpegInfo(b: Uint8Array): JpegInfo | null {
  if (!isJpeg(b)) return null;
  const info: JpegInfo = { orientation: 1, width: 0, height: 0, hasExif: false };
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) {
      p++;
      continue;
    }
    const m = b[p + 1]!;
    if (m === 0xff) {
      p++;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      p += 2;
      continue;
    }
    if (m === 0xd9 || m === 0xda) break; // EOI / start of scan: no more headers
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (len < 2) break;
    const segEnd = Math.min(p + 2 + len, b.length);
    if (m === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66 && b[p + 8] === 0 && b[p + 9] === 0) {
      info.hasExif = true;
      info.orientation = orientationFromTiff(b, p + 10, segEnd);
    } else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && p + 9 <= b.length) {
      info.height = (b[p + 5]! << 8) | b[p + 6]!;
      info.width = (b[p + 7]! << 8) | b[p + 8]!;
    }
    p += 2 + len;
  }
  return info;
}

/** True when the JPEG carries any EXIF/XMP/GPS-bearing APP segment (APP1, APP13) - used by tests to assert stripping. */
export function hasMetadata(b: Uint8Array): boolean {
  if (!isJpeg(b)) return false;
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return false;
    const m = b[p + 1]!;
    if (m === 0xda || m === 0xd9) return false;
    if (m === 0xe1 || m === 0xed) return true;
    p += 2 + ((b[p + 2]! << 8) | b[p + 3]!);
  }
  return false;
}

/** Test/probe helper: returns a copy of a JPEG with an EXIF APP1 (orientation, plus optional extra payload such as fake GPS text) inserted after SOI. */
export function withExif(jpeg: Uint8Array, orientation: number, extra?: Uint8Array): Uint8Array<ArrayBuffer> {
  const x = extra ?? new Uint8Array(0);
  // TIFF (big-endian): header 8 B, IFD0 with 1 entry (orientation) = 2 + 12 + 4 B
  const tiff = new Uint8Array(8 + 18);
  tiff.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const payload = new Uint8Array(6 + tiff.length + x.length);
  payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0);
  payload.set(tiff, 6);
  payload.set(x, 6 + tiff.length);
  const len = payload.length + 2;
  const out = new Uint8Array(jpeg.length + 4 + payload.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set([0xff, 0xe1, len >> 8, len & 0xff], 2);
  out.set(payload, 6);
  out.set(jpeg.subarray(2), 6 + payload.length);
  return out;
}
