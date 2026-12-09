import { describe, expect, it } from 'vitest';
import { MAX_BLUR_PX, MAX_DIM, NONE, PRESETS, PHOTO_MAX_BYTES, bleedPx, blurPx, dimOpacity, encodeUnder, fitLongSide, parse, presetLook, sameWallpaper, sanitize, serialize, type Wallpaper } from './model';
import { wpStrings } from './strings';

const w = (o: Partial<Wallpaper>): Wallpaper => ({ kind: 'preset', id: 'sky', blur: 10, dim: 20, pattern: true, ...o });

describe('presets', () => {
  it('12 unique ids, a name in every language, light and dark looks that differ', () => {
    expect(PRESETS).toHaveLength(12);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(12);
    for (const p of PRESETS) {
      for (const l of ['en', 'ru', 'uk'] as const) expect((wpStrings[l] as Record<string, string>)[p.id], `${l}.${p.id}`).toBeTruthy();
      const light = presetLook(p.id, false, true)!;
      const dark = presetLook(p.id, true, true)!;
      expect(light.image).toContain('data:image/svg+xml');
      expect(light.image).not.toEqual(dark.image);
      expect(presetLook(p.id, true, false)!.image).not.toContain('data:image');
    }
    expect(presetLook('nope', false, true)).toBeNull();
  });
  it('every language has the same keys', () => {
    expect(Object.keys(wpStrings.ru).sort()).toEqual(Object.keys(wpStrings.en).sort());
    expect(Object.keys(wpStrings.uk).sort()).toEqual(Object.keys(wpStrings.en).sort());
  });
  it('dark variants are dark (readable bubbles): every dark base colour has low luminance', () => {
    for (const p of PRESETS)
      for (const c of p.dark) {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
        expect(0.2126 * r! + 0.7152 * g! + 0.0722 * b!, `${p.id} ${c}`).toBeLessThan(110);
      }
  });
  it('the number of background layers matches the number of sizes', () => {
    for (const p of PRESETS) {
      const l = presetLook(p.id, false, true)!;
      expect(l.size.split(',').length).toBe(5);
      expect(presetLook(p.id, false, false)!.size).toBe('cover');
    }
  });
});

describe('serialization', () => {
  it('round-trips', () => {
    for (const x of [w({}), w({ kind: 'photo', id: '', blur: 0, dim: 70, pattern: false }), { ...NONE }]) expect(sameWallpaper(parse(serialize(x)), x)).toBe(true);
  });
  it('garbage becomes none; values are clamped; unknown preset and photo without bytes become none', () => {
    for (const bad of ['', 'not json', '[]', 'null', '42', '{"kind":"preset","id":"zzz"}']) expect(parse(bad).kind).toBe('none');
    expect(sanitize({ kind: 'preset', id: 'sky', blur: 999, dim: -5, pattern: 'x' })).toEqual({ kind: 'preset', id: 'sky', blur: 100, dim: 0, pattern: true });
    expect(sanitize({ kind: 'preset', id: 'sky', blur: NaN, dim: 1e9 })).toMatchObject({ blur: 0, dim: MAX_DIM });
    expect(sanitize({ kind: 'photo' }, false).kind).toBe('none');
    expect(sanitize({ kind: 'photo' }, true).kind).toBe('photo');
    expect(sanitize({ kind: 'preset', id: 'sky', pattern: false }).pattern).toBe(false);
  });
  it('effects map to bounded css values', () => {
    expect(blurPx(0)).toBe(0);
    expect(blurPx(100)).toBe(MAX_BLUR_PX);
    expect(blurPx(1000)).toBe(MAX_BLUR_PX);
    expect(bleedPx(0)).toBe(0);
    expect(bleedPx(100)).toBeGreaterThanOrEqual(MAX_BLUR_PX * 2); // blurred edges never show what is behind
    expect(dimOpacity(MAX_DIM)).toBeCloseTo(0.7);
    expect(dimOpacity(-1)).toBe(0);
  });
});

describe('photo geometry', () => {
  it('fitLongSide keeps the aspect, never upscales', () => {
    expect(fitLongSide(4000, 3000)).toEqual({ w: 1280, h: 960 });
    expect(fitLongSide(3000, 4000)).toEqual({ w: 960, h: 1280 });
    expect(fitLongSide(800, 600)).toEqual({ w: 800, h: 600 });
    expect(fitLongSide(0, 0)).toEqual({ w: 1, h: 1 });
  });
  it('encodeUnder lowers quality, then size, until it fits; throws when nothing does', async () => {
    const calls: [number, number][] = [];
    const out = await encodeUnder(async (q, s) => {
      calls.push([q, s]);
      return new Uint8Array(Math.round(q * s * 600_000));
    });
    expect(out.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    expect(calls[0]).toEqual([0.8, 1]);
    expect(calls.length).toBeGreaterThan(1);
    await expect(encodeUnder(async () => new Uint8Array(PHOTO_MAX_BYTES + 1))).rejects.toThrow();
  });
});
