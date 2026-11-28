/** EXIF orientation -> canvas transform. `w`/`h` are the RAW (stored) pixel size. Pure. */
export interface OrientTransform {
  /** setTransform(a,b,c,d,e,f) then drawImage(src,0,0) paints the upright image into outW x outH */
  m: [number, number, number, number, number, number];
  outW: number;
  outH: number;
}

export function orientTransform(o: number, w: number, h: number): OrientTransform {
  switch (o) {
    case 2:
      return { m: [-1, 0, 0, 1, w, 0], outW: w, outH: h };
    case 3:
      return { m: [-1, 0, 0, -1, w, h], outW: w, outH: h };
    case 4:
      return { m: [1, 0, 0, -1, 0, h], outW: w, outH: h };
    case 5:
      return { m: [0, 1, 1, 0, 0, 0], outW: h, outH: w };
    case 6:
      return { m: [0, 1, -1, 0, h, 0], outW: h, outH: w };
    case 7:
      return { m: [0, -1, -1, 0, h, w], outW: h, outH: w };
    case 8:
      return { m: [0, -1, 1, 0, 0, w], outW: h, outH: w };
    default:
      return { m: [1, 0, 0, 1, 0, 0], outW: w, outH: h };
  }
}

/** Scale so the long side is at most `max`; never upscales. */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number; scale: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}
