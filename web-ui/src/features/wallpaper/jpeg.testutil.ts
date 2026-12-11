/** Test helpers: a tiny JPEG-shaped byte string (SOI, SOF0 with a size, SOS, payload, EOI) and a valid media reference. Not a decodable picture. */
import type { PhotoRef } from './model';

export function fakeJpeg(w = 800, h = 600, payload = 40): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0x00, 0x0c, 3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0];
  const body = Array.from({ length: payload }, (_, i) => (i * 7 + 1) & 0x7f);
  return new Uint8Array([...head, ...body, 0xff, 0xd9]);
}

export const MEDIA_ID = '123e4567-e89b-42d3-a456-426614174000';
export const refOf = (o: Partial<PhotoRef> = {}): PhotoRef => ({ mediaId: MEDIA_ID, key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), size: 1000, w: 800, h: 600, ...o });
/** The wire form of a photo `wallpaper` body. */
export const photoWire = (at: number, o: Partial<PhotoRef> & Record<string, unknown> = {}) => ({ v: 1, t: 'wallpaper', kind: 'photo', id: '', blur: 10, dim: 20, pattern: false, at, mime: 'image/jpeg', ...refOf(), ...o });
