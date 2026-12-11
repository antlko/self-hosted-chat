import { describe, expect, it } from 'vitest';
import { MEDIA_ID, fakeJpeg, photoWire, refOf } from './jpeg.testutil';
import { EMPTY_SLOT, isJpeg, sanitizeRef, toPhotoBody, MAX_BLUR_PX, MAX_DIM, NONE, PRESETS, fold, sanitizeSlot, toBody, type Slot, PHOTO_MAX_BYTES, bleedPx, blurPx, dimOpacity, encodeUnder, fitLongSide, parse, presetLook, sameWallpaper, sanitize, serialize, type Wallpaper } from './model';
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

describe('shared wallpaper reducer (ADR-007)', () => {
  const wire = (id: string, at: number, extra: Record<string, unknown> = {}) => ({ v: 1, t: 'wallpaper', kind: 'preset', id, blur: 10, dim: 20, pattern: true, at, ...extra });
  const row = (seq: number, sender: string, body: unknown) => ({ seq, sender, body });
  const run = (rows: ReturnType<typeof row>[], s: Slot = EMPTY_SLOT): Slot => rows.reduce((acc, r) => fold(acc, r).slot, s);

  it('higher seq wins, whoever sent it', () => {
    const s = run([row(1, 'a', wire('sky', 100)), row(2, 'b', wire('mint', 50))]);
    expect(s.wp.id).toBe('mint');
    expect(s.seq).toBe(2);
    expect(s.lastAt).toEqual({ a: 100, b: 50 });
  });
  it('out-of-order arrival converges: a lower seq never replaces a higher one', () => {
    const rows = [row(1, 'a', wire('sky', 100)), row(2, 'b', wire('mint', 200)), row(3, 'a', wire('sand', 300))];
    const inOrder = run(rows);
    const shuffled = run([rows[2]!, rows[0]!, rows[1]!]);
    expect(shuffled.wp).toEqual(inOrder.wp);
    expect(shuffled.seq).toBe(3);
  });
  it('idempotent: re-applying the same row (or the whole history) changes nothing', () => {
    const rows = [row(1, 'a', wire('sky', 100)), row(2, 'b', wire('mint', 200))];
    const once = run(rows);
    const r = fold(once, rows[1]!);
    expect(r.applied).toBe(false);
    expect(r.slot).toBe(once); // the very same object
    expect(run(rows, once)).toEqual(once);
  });
  it('a stale outbox retry (older `at` of the same sender, later seq) is ignored', () => {
    let s = run([row(1, 'a', wire('sky', 100)), row(2, 'a', wire('mint', 200))]);
    const r = fold(s, row(3, 'a', wire('sky', 100))); // the first change re-sent late
    expect(r.applied).toBe(false);
    s = r.slot;
    expect(s.wp.id).toBe('mint');
  });
  it('a liar with a huge `at` only blocks the liar, not the other person', () => {
    let s = run([row(1, 'liar', wire('sky', Number.MAX_SAFE_INTEGER))]);
    expect(fold(s, row(2, 'liar', wire('mint', 5))).applied).toBe(false);
    const r = fold(s, row(3, 'honest', wire('sand', 1_700_000_000_000)));
    expect(r.applied).toBe(true);
    s = r.slot;
    expect(s.wp.id).toBe('sand');
  });
  it('an unknown preset id becomes none (never a CSS value)', () => {
    const s = run([row(1, 'a', wire('sky', 1)), row(2, 'a', wire('url(javascript:alert(1))', 2))]);
    expect(s.wp.kind).toBe('none');
    expect(s.seq).toBe(2);
  });
  it('hostile values are clamped / sanitised; a photo kind from the wire is none', () => {
    const s = run([row(1, 'a', wire('sky', 1, { blur: 9e9, dim: -5, pattern: 'yes' }))]);
    expect(s.wp).toMatchObject({ kind: 'preset', id: 'sky', blur: 100, dim: 0 });
    expect(run([row(1, 'a', wire('sky', 1, { kind: 'photo' }))]).wp.kind).toBe('none');
    for (const bad of [null, 'x', 7, [], {}, wire('sky', -1), wire('sky', 1.5), wire('sky', Number.NaN), { ...wire('sky', 1), at: '5' }]) {
      expect(fold(EMPTY_SLOT, row(1, 'a', bad)).applied).toBe(false);
    }
    expect(fold(EMPTY_SLOT, row(-1, 'a', wire('sky', 1))).applied).toBe(false);
    expect(fold(EMPTY_SLOT, row(1, '', wire('sky', 1))).applied).toBe(false);
  });
  it('no wire string reaches the displayed value: only PRESETS ids survive', () => {
    const s = run([row(1, 'a', wire('sky', 1, { id: 'sky', extra: '"><script>' }))]);
    expect(Object.keys(s.wp).sort()).toEqual(['blur', 'dim', 'id', 'kind', 'pattern']);
    expect(PRESETS.some((p) => p.id === s.wp.id)).toBe(true);
  });
  it('fold keeps unrelated fields of the slot (generic over Shared)', () => {
    const r = fold({ ...EMPTY_SLOT, sentAt: 77 }, row(1, 'a', wire('sky', 1)));
    expect(r.slot.sentAt).toBe(77);
  });
  it('toBody: `at` is max(now, last+1), strictly rising even with a stuck or backwards clock', () => {
    const w: Wallpaper = { kind: 'preset', id: 'sky', blur: 5, dim: 6, pattern: false };
    expect(toBody(w, 0, 1000).at).toBe(1000);
    expect(toBody(w, 1000, 1000).at).toBe(1001);
    expect(toBody(w, 5000, 1000).at).toBe(5001);
    expect(toBody(w, 0, 1000)).toEqual({ v: 1, t: 'wallpaper', kind: 'preset', id: 'sky', blur: 5, dim: 6, pattern: false, at: 1000 });
  });
  it('toBody: none and photo carry no photo, no id, no effects', () => {
    expect(toBody(NONE, 0, 1)).toEqual({ v: 1, t: 'wallpaper', kind: 'none', id: '', blur: 0, dim: 0, pattern: false, at: 1 });
    expect(toBody({ kind: 'photo', id: 'x', blur: 3, dim: 3, pattern: true }, 0, 1).kind).toBe('none');
  });
  it('sanitizeSlot repairs a damaged stored slot', () => {
    expect(sanitizeSlot('junk')).toEqual(EMPTY_SLOT);
    const s = sanitizeSlot({ wp: { kind: 'photo', id: 'x' }, seq: 1.5, upTo: -3, lastAt: { a: 'x', b: 5 } });
    expect(s).toMatchObject({ seq: -1, upTo: 0, lastAt: { a: -1, b: 5 } });
    expect(s.wp.kind).toBe('none');
  });
});

describe('shared photo wallpaper (ADR-007 update 2026-12-10)', () => {
  const row = (seq: number, sender: string, body: unknown) => ({ seq, sender, body });
  const preset = (at: number) => ({ v: 1, t: 'wallpaper', kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true, at });
  it('a valid photo row sets wp kind photo + ref and orders by seq like presets', () => {
    const r = fold(EMPTY_SLOT, row(1, 'a', photoWire(100)));
    expect(r.applied).toBe(true);
    expect(r.slot.wp).toEqual({ kind: 'photo', id: '', blur: 10, dim: 20, pattern: false });
    expect(r.slot.ref).toEqual(refOf());
    expect(fold(r.slot, row(1, 'b', photoWire(5, { mediaId: '223e4567-e89b-42d3-a456-426614174000' }))).applied).toBe(false); // equal seq
    const p = fold(r.slot, row(2, 'b', preset(1)));
    expect(p.slot.wp.kind).toBe('preset');
    expect(p.slot.ref).toBeUndefined(); // the reference does not outlive the photo
    const again = fold(p.slot, row(3, 'a', photoWire(200, { mediaId: '223e4567-e89b-42d3-a456-426614174000' })));
    expect(again.slot.ref?.mediaId).toBe('223e4567-e89b-42d3-a456-426614174000');
  });
  it('a stale retry of my own older photo (older at, later seq) is ignored', () => {
    const s = fold(EMPTY_SLOT, row(1, 'a', photoWire(100, { dim: 5 }))).slot;
    expect(fold(s, row(2, 'a', photoWire(50))).applied).toBe(false);
  });
  it('a photo row with an invalid reference sets the default background (never a half photo)', () => {
    for (const bad of [{ mediaId: '../x' }, { size: 400_001 }, { key: 'short' }, { w: 0 }, { ctSha256: undefined }]) {
      const r = fold(EMPTY_SLOT, row(1, 'a', photoWire(1, bad as never)));
      expect(r.slot.wp.kind, JSON.stringify(bad)).toBe('none');
      expect(r.slot.ref).toBeUndefined();
    }
  });
  it('sanitizeRef: the same bounds as the decoder; extra keys are not copied', () => {
    expect(sanitizeRef({ ...refOf(), evil: 'x', mime: 'text/html' })).toEqual(refOf());
    expect(sanitizeRef({ ...refOf(), size: 0 })).toBeNull();
    expect(sanitizeRef({ ...refOf(), h: 5000 })).toBeNull();
    expect(sanitizeRef(null)).toBeNull();
    expect(sanitizeRef({ ...refOf(), mediaId: MEDIA_ID.toUpperCase() })).toBeNull();
  });
  it('sanitizeSlot keeps a valid photo slot and repairs a photo without a reference', () => {
    const ok = sanitizeSlot({ wp: { kind: 'photo', blur: 4, dim: 5 }, ref: refOf(), seq: 3, upTo: 3, lastAt: {} });
    expect(ok.wp.kind).toBe('photo');
    expect(ok.ref).toEqual(refOf());
    const bad = sanitizeSlot({ wp: { kind: 'photo' }, ref: { ...refOf(), key: 1 }, seq: 3 });
    expect(bad.wp.kind).toBe('none');
    expect(bad.ref).toBeUndefined();
  });
  it('toPhotoBody builds exactly the wire shape (jpeg, id empty, no pattern) and keeps `at` rising', () => {
    const b = toPhotoBody({ kind: 'photo', id: 'x', blur: 3, dim: 90, pattern: true }, refOf(), 5000, 1000);
    expect(b).toEqual({ ...photoWire(5001, { blur: 3, dim: 70 }), pattern: false });
    expect(b.size).toBeLessThanOrEqual(400_000);
  });
  it('isJpeg: markers, cap and truncation', () => {
    expect(isJpeg(fakeJpeg())).toBe(true);
    expect(isJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xd9]))).toBe(false);
    expect(isJpeg(fakeJpeg().subarray(0, 20))).toBe(false);
    expect(isJpeg(fakeJpeg(8, 8, 500), 100)).toBe(false);
    expect(isJpeg(new Uint8Array(0))).toBe(false);
  });
});
