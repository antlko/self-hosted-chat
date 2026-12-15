import { describe, expect, it } from 'vitest';
import { MEDIA_ID, fakeJpeg, photoWire, refOf } from './jpeg.testutil';
import { EMPTY_SLOT, isJpeg, sanitizeRef, toPhotoBody, MAX_BLUR_PX, MAX_DIM, NONE, PRESETS, fold, sanitizeSlot, toBody, type Slot, PHOTO_MAX_BYTES, bleedPx, blurPx, dimOpacity, encodeUnder, fitLongSide, fromWire, parse, presetLook, sameWallpaper, sanitize, serialize, type Wallpaper } from './model';
import { wpStrings } from './strings';
import { PATTERN_IDS, migratePatternId } from './patterns';

const w = (o: Partial<Wallpaper>): Wallpaper => ({ kind: 'preset', id: 'sky', blur: 10, dim: 20, pattern: true, ...o });

const OLD_IDS = ['sky', 'dusk', 'mint', 'sand', 'ocean', 'berry', 'forest', 'peach', 'slate', 'aurora', 'candy', 'graphite'];
const NEW_IDS = ['lagoon', 'sunset', 'lavender', 'citrus', 'night', 'rose', 'emerald', 'cosmos'];
const FX_IDS = ['fx-aurora', 'fx-shimmer', 'fx-bokeh', 'fx-waves', 'fx-stars', 'fx-snow', 'fx-rain', 'fx-embers'];

describe('presets', () => {
  it('28 unique ids: the 12 old ones in their old order, then the 8 new ones, then the 8 animated ones; a name in every language; 4 colours per theme', () => {
    expect(PRESETS.map((p) => p.id)).toEqual([...OLD_IDS, ...NEW_IDS, ...FX_IDS]);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(28);
    expect(PRESETS.filter((p) => p.fx).map((p) => p.id)).toEqual(FX_IDS);
    for (const id of FX_IDS) expect(id.length, id).toBeLessThanOrEqual(16); // the wire decoder's cap (engine/body.ts)
    for (const p of PRESETS) {
      for (const l of ['en', 'ru', 'uk'] as const) expect((wpStrings[l] as Record<string, string>)[p.id], `${l}.${p.id}`).toBeTruthy();
      expect(p.light).toHaveLength(4);
      expect(p.dark).toHaveLength(4);
      for (const c of [...p.light, ...p.dark]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
      const light = presetLook(p.id, false, true)!;
      const dark = presetLook(p.id, true, true)!;
      expect(light.colors).not.toEqual(dark.colors);
      expect(light.pattern).toContain('data:image/svg+xml');
      expect(light.pattern).not.toEqual(dark.pattern); // ~12% line art vs ~55% mask
      expect(presetLook(p.id, true, false)!.pattern).toBeNull();
    }
  });
  it('an unknown id has no look (the default background shows)', () => {
    expect(presetLook('nope', false, true)).toBeNull();
    expect(presetLook('future-one', true, false)).toBeNull();
  });
  it('old pattern ids migrate to the nearest new tile; new ids and junk are handled', () => {
    expect(['snow', 'dots', 'waves', 'diamonds', 'plus', 'doodle'].map(migratePatternId)).toEqual(['weather', 'geometry', 'weather', 'geometry', 'geometry', 'nature']);
    for (const id of PATTERN_IDS) expect(migratePatternId(id)).toBe(id);
    expect(migratePatternId('???')).toBe('geometry');
    for (const p of PRESETS) expect(PATTERN_IDS).toContain(p.pattern);
  });
  it('every language has the same keys', () => {
    expect(Object.keys(wpStrings.ru).sort()).toEqual(Object.keys(wpStrings.en).sort());
    expect(Object.keys(wpStrings.uk).sort()).toEqual(Object.keys(wpStrings.en).sort());
  });
  // Relaxed from 110 to 150 (2026-12-14): dark meshes must be visibly coloured (the owner found the deep ones indistinguishable). Bubbles are
  // opaque with their own colours and the Dim slider still darkens the art, so text contrast does not depend on this value; 150 still keeps every dark
  // colour well below mid-grey.
  it('dark variants are dark (readable bubbles): every dark base colour has bounded luminance', () => {
    for (const p of PRESETS)
      for (const c of p.dark) {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
        expect(0.2126 * r! + 0.7152 * g! + 0.0722 * b!, `${p.id} ${c}`).toBeLessThan(150);
      }
  });
  it('forward compatibility: a well-formed unknown preset id is kept (as a preset), anything else is none', () => {
    for (const id of ['zeta', 'future-bg-2', 'a', 'a'.padEnd(24, 'b')]) {
      expect(sanitize({ kind: 'preset', id, blur: 5, dim: 5, pattern: true })).toMatchObject({ kind: 'preset', id });
      expect(parse(serialize(w({ id }))).id).toBe(id);
      expect(fromWire({ kind: 'preset', id, blur: 1, dim: 2, pattern: true })).toMatchObject({ kind: 'preset', id });
    }
    for (const id of ['', 'Sky', '1abc', '-x', 'a_b', 'a b', 'a'.padEnd(25, 'b'), '<img>', '"><script>', 'sky\n']) {
      expect(sanitize({ kind: 'preset', id, blur: 0, dim: 0, pattern: true }).kind, JSON.stringify(id)).toBe('none');
      expect(fromWire({ kind: 'preset', id }).kind).toBe('none');
    }
  });
  it('fold with a known id is unchanged; with an unknown id it applies as a preset and the display falls back to the default', () => {
    const known = fold(EMPTY_SLOT, { seq: 1, sender: 'a', body: { kind: 'preset', id: 'cosmos', blur: 10, dim: 20, pattern: true, at: 5 } });
    expect(known.applied).toBe(true);
    expect(known.slot.wp).toEqual({ kind: 'preset', id: 'cosmos', blur: 10, dim: 20, pattern: true });
    const unk = fold(EMPTY_SLOT, { seq: 1, sender: 'a', body: { kind: 'preset', id: 'tomorrow', blur: 0, dim: 0, pattern: true, at: 5 } });
    expect(unk.applied).toBe(true);
    expect(unk.slot.wp).toMatchObject({ kind: 'preset', id: 'tomorrow' });
    expect(presetLook('tomorrow', false, true)).toBeNull();
    // ordering is untouched: a lower seq / older `at` still loses
    expect(fold(unk.slot, { seq: 1, sender: 'a', body: { kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true, at: 9 } }).applied).toBe(false);
    expect(fold(unk.slot, { seq: 2, sender: 'a', body: { kind: 'preset', id: 'sky', blur: 0, dim: 0, pattern: true, at: 4 } }).applied).toBe(false);
  });
  it('the wire body of a preset is unchanged (7 keys)', () => {
    expect(Object.keys(toBody(w({ id: 'lagoon' }), 0, 1000)).sort()).toEqual(['at', 'blur', 'dim', 'id', 'kind', 'pattern', 't', 'v']);
  });
});

describe('serialization', () => {
  it('round-trips', () => {
    for (const x of [w({}), w({ kind: 'photo', id: '', blur: 0, dim: 70, pattern: false }), { ...NONE }]) expect(sameWallpaper(parse(serialize(x)), x)).toBe(true);
  });
  it('garbage becomes none; values are clamped; unknown preset and photo without bytes become none', () => {
    for (const bad of ['', 'not json', '[]', 'null', '42', '{"kind":"preset","id":"ZZZ"}', '{"kind":"preset","id":"<b>"}']) expect(parse(bad).kind).toBe('none');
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
    expect(fitLongSide(4000, 3000)).toEqual({ w: 1920, h: 1440 });
    expect(fitLongSide(3000, 4000)).toEqual({ w: 1440, h: 1920 });
    expect(fitLongSide(800, 600)).toEqual({ w: 800, h: 600 });
    expect(fitLongSide(0, 0)).toEqual({ w: 1, h: 1 });
  });
  it('encodeUnder lowers quality, then size, until it fits; throws when nothing does', async () => {
    const calls: [number, number][] = [];
    const out = await encodeUnder(async (q, s) => {
      calls.push([q, s]);
      return new Uint8Array(Math.round(q * s * 1_500_000));
    });
    expect(out.length).toBeLessThanOrEqual(PHOTO_MAX_BYTES);
    expect(calls[0]).toEqual([0.9, 1]);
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
  it('no wire string reaches the displayed value: only a plain id survives, extra keys never', () => {
    const s = run([row(1, 'a', wire('sky', 1, { id: 'sky', extra: '"><script>' }))]);
    expect(Object.keys(s.wp).sort()).toEqual(['blur', 'dim', 'id', 'kind', 'pattern']);
    expect(PRESETS.some((p) => p.id === s.wp.id)).toBe(true);
    expect(run([row(1, 'a', wire('sky', 1, { id: 'url(x)' }))]).wp.kind).toBe('none');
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
    for (const bad of [{ mediaId: '../x' }, { size: 1_200_001 }, { key: 'short' }, { w: 0 }, { ctSha256: undefined }]) {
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
    expect(b.size).toBeLessThanOrEqual(1_200_000);
  });
  it('isJpeg: markers, cap and truncation', () => {
    expect(isJpeg(fakeJpeg())).toBe(true);
    expect(isJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xd9]))).toBe(false);
    expect(isJpeg(fakeJpeg().subarray(0, 20))).toBe(false);
    expect(isJpeg(fakeJpeg(8, 8, 500), 100)).toBe(false);
    expect(isJpeg(new Uint8Array(0))).toBe(false);
  });
});
