import { describe, expect, it } from 'vitest';
import { AVATAR_MAX_B64, DELETABLE, WALLPAPER_PHOTO_MAX_BYTES, decodeBody, encodeBody, MAX_FWD_NAME, normalizeExtras, PINNABLE, PREVIEWABLE, previewOf, REACTABLE, sanitizeFwdName, type TextBody } from './body';
import { enc } from './text';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const parse = (o: unknown) => decodeBody(enc.encode(typeof o === 'string' ? o : JSON.stringify(o)));
const text = (extra: Record<string, unknown>) => parse({ v: 1, t: 'text', text: 'hi', ...extra }) as TextBody;
const media = {
  mediaId: ID,
  key: 'A'.repeat(43),
  noncePrefix: 'B'.repeat(11),
  ctSha256: 'C'.repeat(43),
  mime: 'application/pdf',
  size: 10,
};

describe('call body hb (caller liveness)', () => {
  const call = { v: 1, t: 'call', callId: 'c1', callKey: 'k', video: false };
  it('round trips hb:1 and parses an old-style body without it', () => {
    expect(decodeBody(encodeBody({ ...call, hb: 1 } as never))).toEqual({ ...call, hb: 1 });
    const old = parse(call);
    expect(old).toEqual(call);
    expect('hb' in old!).toBe(false);
  });
  it('drops an invalid hb instead of rejecting the call', () => {
    for (const bad of [0, 2, true, 'yes', null, [1], {}]) expect(parse({ ...call, hb: bad }), JSON.stringify(bad)).toEqual(call);
  });
});

describe('reply / fwd decoding', () => {
  it('old-format messages are unchanged (no extra keys appear)', () => {
    expect(parse({ v: 1, t: 'text', text: 'hi' })).toEqual({ v: 1, t: 'text', text: 'hi' });
    expect(Object.keys(parse({ v: 1, t: 'text', text: 'hi' })!)).toEqual(['v', 't', 'text']);
  });
  it('keeps a valid reply and fwd on text, file, photo and voice', () => {
    const reply = { id: ID, from: 'user-1', seq: 7 };
    const fwd = { name: 'Ann' };
    expect(text({ reply, fwd })).toEqual({ v: 1, t: 'text', text: 'hi', reply, fwd });
    expect(parse({ v: 1, t: 'file', ...media, name: 'a.pdf', reply, fwd })).toMatchObject({ t: 'file', reply, fwd });
    expect(parse({ v: 1, t: 'photo', ...media, mime: 'image/jpeg', w: 4, h: 4, reply, fwd })).toMatchObject({ t: 'photo', reply, fwd });
    expect(parse({ v: 1, t: 'voice', ...media, mime: 'audio/webm', duration: 2, waveform: [1, 2], reply, fwd })).toMatchObject({ t: 'voice', reply, fwd });
  });
  it('seq is optional', () => {
    expect(text({ reply: { id: ID, from: 'u' } }).reply).toEqual({ id: ID, from: 'u' });
  });
  const badReplies: [string, unknown][] = [
    ['string', 'x'],
    ['null', null],
    ['array', [ID]],
    ['number', 5],
    ['missing from', { id: ID }],
    ['missing id', { from: 'u' }],
    ['uppercase uuid', { id: ID.toUpperCase(), from: 'u' }],
    ['not a uuid', { id: 'abc', from: 'u' }],
    ['huge id', { id: 'a'.repeat(100_000), from: 'u' }],
    ['id number', { id: 5, from: 'u' }],
    ['huge from', { id: ID, from: 'u'.repeat(65) }],
    ['from with spaces/html', { id: ID, from: '<b>x</b>' }],
    ['empty from', { id: ID, from: '' }],
    ['seq string', { id: ID, from: 'u', seq: '5' }],
    ['seq negative', { id: ID, from: 'u', seq: -1 }],
    ['seq fraction', { id: ID, from: 'u', seq: 1.5 }],
    ['seq huge', { id: ID, from: 'u', seq: 2 ** 40 }],
    ['seq zero', { id: ID, from: 'u', seq: 0 }],
  ];
  for (const [name, reply] of badReplies)
    it(`drops a malformed reply (${name}) but keeps the message`, () => {
      expect(text({ reply })).toEqual({ v: 1, t: 'text', text: 'hi' });
    });
  const badFwd: [string, unknown][] = [
    ['string', 'Ann'],
    ['null', null],
    ['array', ['Ann']],
    ['no name', {}],
    ['name number', { name: 5 }],
    ['empty', { name: '' }],
    ['blank', { name: '   ' }],
    ['only controls', { name: '\u0000‮​' }],
    ['oversized', { name: 'x'.repeat(10_000) }],
  ];
  for (const [name, fwd] of badFwd)
    it(`drops a malformed fwd (${name}) but keeps the message`, () => {
      expect(text({ fwd })).toEqual({ v: 1, t: 'text', text: 'hi' });
    });
  it('a bad reply does not drop a good fwd and vice versa', () => {
    expect(text({ reply: 'x', fwd: { name: 'Bo' } })).toEqual({ v: 1, t: 'text', text: 'hi', fwd: { name: 'Bo' } });
    expect(text({ reply: { id: ID, from: 'u' }, fwd: 3 })).toEqual({ v: 1, t: 'text', text: 'hi', reply: { id: ID, from: 'u' } });
  });
  it('a bad reply never makes a media body undecodable', () => {
    expect(parse({ v: 1, t: 'file', ...media, name: 'a.pdf', reply: 9, fwd: 9 })).toMatchObject({ t: 'file', name: 'a.pdf' });
  });
  it('does not copy unknown keys and is immune to __proto__ keys', () => {
    const raw = `{"v":1,"t":"text","text":"hi","reply":{"id":"${ID}","from":"u","__proto__":{"polluted":1},"extra":1},"fwd":{"name":"Ann","__proto__":{"polluted":1},"userId":"secret"},"__proto__":{"polluted":2}}`;
    const b = parse(raw) as TextBody;
    expect(b.reply).toEqual({ id: ID, from: 'u' });
    expect(b.fwd).toEqual({ name: 'Ann' });
    expect(Object.keys(b).sort()).toEqual(['fwd', 'reply', 't', 'text', 'v']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((b as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('fwd name is sanitised on receive', () => {
    expect(text({ fwd: { name: '  Ann‮\nB\u0000ob  ' } }).fwd).toEqual({ name: 'Ann B ob' });
  });
});

describe('sanitizeFwdName', () => {
  it('trims, strips controls and bidi marks, collapses whitespace', () => {
    expect(sanitizeFwdName('  A\tB\n\nC ')).toBe('A B C');
    expect(sanitizeFwdName('‮evil‬')).toBe('evil');
  });
  it('cuts at 64 code points without splitting a surrogate pair', () => {
    const n = sanitizeFwdName('\u{1F600}'.repeat(80));
    expect(Array.from(n)).toHaveLength(MAX_FWD_NAME);
    expect(n).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
  const BLANK_CPS = [0x061c, 0x00ad, 0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x2800, 0x180e];
  it.each(BLANK_CPS.map((c) => [`U+${c.toString(16).toUpperCase().padStart(4, '0')}`, String.fromCodePoint(c)]))('%s is replaced by a space and a name made only of it is empty', (_n, ch) => {
    expect(sanitizeFwdName(`A${ch}B`)).toBe('A B');
    expect(sanitizeFwdName(`${ch}${ch}`)).toBe('');
    expect(sanitizeFwdName(` ${ch} `)).toBe('');
    expect(decodeBody(encodeBody({ v: 1, t: 'text', text: 'x', fwd: { name: ch } } as TextBody))).toEqual({ v: 1, t: 'text', text: 'x' });
    expect(normalizeExtras({ fwd: { name: ch } })).toBeNull();
  });
  const ATTACHED: [string, number][] = [['FE00', 0xfe00], ['FE0F', 0xfe0f], ['E0100', 0xe0100], ['E01EF', 0xe01ef], ['E0000', 0xe0000], ['E0020', 0xe0020], ['E007F', 0xe007f]];
  it.each(ATTACHED)('variation selector / tag character U+%s is removed without a gap and alone makes no name', (_n, c) => {
    const ch = String.fromCodePoint(c);
    expect(sanitizeFwdName(`A${ch}B`)).toBe('AB');
    expect(sanitizeFwdName(ch.repeat(3))).toBe('');
  });
  it('the existing strip set still holds (zero-width, bidi, line separators, BOM, controls)', () => {
    for (const c of [0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2028, 0x2029, 0x2060, 0x2066, 0x2069, 0xfeff, 0x0, 0x1f, 0x7f, 0x9f]) expect(sanitizeFwdName(`A${String.fromCodePoint(c)}B`)).toBe('A B');
  });
  it('keeps a legit ZWJ in emoji sequences and joiners in normal text, drops stray joiners', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(sanitizeFwdName(`Fam ${family}`)).toBe(`Fam ${family}`);
    expect(sanitizeFwdName('\u2764\uFE0F\u200D\u{1F525}')).toBe('\u2764\u200D\u{1F525}'); // heart on fire: the selector goes, the joiner stays
    expect(sanitizeFwdName('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645')).toBe('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'); // Persian ZWNJ
    expect(sanitizeFwdName('\u200DAnn\u200D')).toBe('Ann');
    expect(sanitizeFwdName('A \u200D B')).toBe('A B');
    expect(sanitizeFwdName('\u200D\u200C\u200D')).toBe('');
    expect(sanitizeFwdName('Ann Lee \u00C9mile')).toBe('Ann Lee \u00C9mile');
  });
  it('non-strings give an empty name', () => {
    expect(sanitizeFwdName(undefined)).toBe('');
    expect(sanitizeFwdName({})).toBe('');
  });
});

describe('normalizeExtras (sending side)', () => {
  it('accepts valid input and normalises the name', () => {
    expect(normalizeExtras({ reply: { id: ID, from: 'u' }, fwd: { name: ' Ann ' } })).toEqual({ reply: { id: ID, from: 'u' }, fwd: { name: 'Ann' } });
    expect(normalizeExtras(undefined)).toEqual({});
  });
  it('rejects instead of dropping', () => {
    expect(normalizeExtras({ reply: { id: 'x', from: 'u' } })).toBeNull();
    expect(normalizeExtras({ fwd: { name: '' } })).toBeNull();
  });
  it('encodes to a body the receiver decodes identically', () => {
    const extras = normalizeExtras({ reply: { id: ID, from: 'u', seq: 3 }, fwd: { name: 'Ann' } })!;
    const body: TextBody = { v: 1, t: 'text', text: 'x', ...extras };
    expect(decodeBody(encodeBody(body))).toEqual(body);
  });
});

describe('wallpaper body (ADR-007, PROTOCOL 5e)', () => {
  const ok = { v: 1, t: 'wallpaper', kind: 'preset', id: 'aurora', blur: 20, dim: 40, pattern: true, at: 1_700_000_000_000 };
  const unknown = { v: 1, t: 'unknown' };
  it('decodes a valid body exactly and round-trips through encodeBody', () => {
    expect(parse(ok)).toEqual(ok);
    expect(decodeBody(encodeBody(ok as never))).toEqual(ok);
    expect(parse({ ...ok, kind: 'none', id: '' })).toEqual({ ...ok, kind: 'none', id: '' });
  });
  it('accepts the boundaries: 0 and 100, id of 16 chars (and a well-formed unknown id), at 0 and MAX_SAFE_INTEGER', () => {
    expect(parse({ ...ok, blur: 0, dim: 0, at: 0 })).toMatchObject({ t: 'wallpaper', blur: 0, dim: 0, at: 0 });
    expect(parse({ ...ok, blur: 100, dim: 100, at: Number.MAX_SAFE_INTEGER })).toMatchObject({ blur: 100, dim: 100, at: Number.MAX_SAFE_INTEGER });
    expect(parse({ ...ok, id: 'x'.repeat(16) })).toMatchObject({ t: 'wallpaper', id: 'x'.repeat(16) });
  });
  it('anything structurally wrong is unknown: kinds, types, ranges, floats, missing keys, oversize id', () => {
    const bad: Record<string, unknown>[] = [
      { kind: 'photo' }, { kind: 'PRESET' }, { kind: '' }, { kind: 1 }, { kind: undefined },
      { id: 'x'.repeat(17) }, { id: 5 }, { id: null }, { id: undefined },
      { blur: -1 }, { blur: 101 }, { blur: 1.5 }, { blur: '5' }, { blur: null }, { blur: undefined },
      { dim: -1 }, { dim: 101 }, { dim: 0.1 }, { dim: '5' }, { dim: undefined },
      { pattern: 1 }, { pattern: 'true' }, { pattern: null }, { pattern: undefined },
      { at: -1 }, { at: 1.5 }, { at: Number.MAX_SAFE_INTEGER + 2 }, { at: 1e300 }, { at: '5' }, { at: null }, { at: undefined },
    ];
    for (const b of bad) expect(parse({ ...ok, ...b }), JSON.stringify(b)).toEqual(unknown);
    // JSON cannot carry NaN / Infinity as numbers: they become null (or the text is invalid) and are rejected all the same
    expect(parse({ ...ok, at: Number.NaN })).toEqual(unknown);
    expect(parse({ ...ok, at: Number.POSITIVE_INFINITY })).toEqual(unknown);
    expect(parse(JSON.stringify(ok).replace('"at":1700000000000', '"at":1e999'))).toEqual(unknown);
    expect(parse({ v: 1, t: 'wallpaper' })).toEqual(unknown);
  });
  it('reads only the seven keys: extra keys (also __proto__) are dropped, nothing is copied wholesale', () => {
    const raw = JSON.stringify(ok).replace('{', '{"__proto__":{"polluted":1},"constructor":{"x":1},"from":"someone","css":"url(x)",');
    const got = parse(raw) as unknown as Record<string, unknown>;
    expect(got).toEqual(ok);
    expect(Object.keys(got).sort()).toEqual(['at', 'blur', 'dim', 'id', 'kind', 'pattern', 't', 'v']);
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('is previewable (a new-message line in the chat list) but not deletable or reactable', () => {
    expect(PREVIEWABLE.has('wallpaper')).toBe(true);
    expect(DELETABLE.has('wallpaper')).toBe(false);
    expect(REACTABLE.has('wallpaper')).toBe(false);
    expect(previewOf(parse(ok))).toBe('');
  });
});

describe('wallpaper body kind photo (ADR-007 update 2026-12-10, PROTOCOL 5e)', () => {
  const ok = { v: 1, t: 'wallpaper', kind: 'photo', id: '', blur: 10, dim: 30, pattern: false, at: 1_700_000_000_000, mediaId: ID, key: 'A'.repeat(43), noncePrefix: 'B'.repeat(11), ctSha256: 'C'.repeat(43), mime: 'image/jpeg', size: 250_000, w: 1280, h: 720 };
  const unknown = { v: 1, t: 'unknown' };
  it('decodes a valid photo body exactly and round-trips through encodeBody', () => {
    expect(parse(ok)).toEqual(ok);
    expect(decodeBody(encodeBody(ok as never))).toEqual(ok);
  });
  it('accepts the boundaries: size 1 and the 1 200 000 byte cap, w/h 1 and 4096', () => {
    expect(parse({ ...ok, size: 1, w: 1, h: 1 })).toMatchObject({ kind: 'photo', size: 1 });
    expect(parse({ ...ok, size: WALLPAPER_PHOTO_MAX_BYTES, w: 4096, h: 4096 })).toMatchObject({ kind: 'photo', size: 1_200_000 });
  });
  it('every malformed field is unknown: oversize, wrong mime, bad ids / keys / digests, bad dimensions, non-empty id, thumb', () => {
    const bad: Record<string, unknown>[] = [
      { size: WALLPAPER_PHOTO_MAX_BYTES + 1 }, { size: 512 * 1024 * 1024 }, { size: 0 }, { size: -1 }, { size: 1.5 }, { size: '10' }, { size: undefined },
      { mime: 'image/png' }, { mime: 'image/jpeg; charset=x' }, { mime: 'IMAGE/JPEG' }, { mime: 'application/pdf' }, { mime: undefined },
      { mediaId: 'nope' }, { mediaId: ID.toUpperCase() }, { mediaId: `${ID}/../x` }, { mediaId: undefined },
      { key: 'A'.repeat(42) }, { key: 'A'.repeat(43) + '=' }, { key: '!'.repeat(43) }, { key: undefined },
      { noncePrefix: 'B'.repeat(10) }, { noncePrefix: undefined },
      { ctSha256: 'C'.repeat(44) }, { ctSha256: undefined },
      { w: 0 }, { w: 4097 }, { w: 1.5 }, { w: '5' }, { w: undefined }, { h: 0 }, { h: 4097 }, { h: undefined },
      { id: 'sky' }, { thumb: 'AAAA' }, { blur: 101 }, { dim: -1 }, { pattern: 'no' }, { at: -1 },
    ];
    for (const b of bad) expect(parse({ ...ok, ...b }), JSON.stringify(b)).toEqual(unknown);
  });
  it('extra keys are dropped (also __proto__, bg, caption, reply)', () => {
    const raw = JSON.stringify(ok).replace('{', '{"__proto__":{"polluted":1},"caption":"x","bg":"ffffff","reply":{"id":"x"},"url":"javascript:1",');
    const got = parse(raw) as unknown as Record<string, unknown>;
    expect(got).toEqual(ok);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('a preset or none body does not carry media keys even when they are sent', () => {
    expect(parse({ ...ok, kind: 'preset', id: 'sky' })).toEqual({ v: 1, t: 'wallpaper', kind: 'preset', id: 'sky', blur: 10, dim: 30, pattern: false, at: ok.at });
  });
});

describe('profile body app version (ADR-011)', () => {
  const prof = { v: 1, t: 'profile', name: 'Ann' };
  it('decodes app + b', () => {
    expect(parse({ ...prof, app: 'v1.7.1', b: 'a1b2c3d4' })).toMatchObject({ t: 'profile', name: 'Ann', app: 'v1.7.1', b: 'a1b2c3d4' });
  });
  it('an old payload without the field is still accepted and carries no app', () => {
    const b = parse(prof) as unknown as Record<string, unknown>;
    expect(b.name).toBe('Ann');
    expect(b.app).toBeUndefined();
    expect(b.b).toBeUndefined();
  });
  it('drops hostile / oversized / wrongly typed values while the profile (name, photo) is kept', () => {
    const bad = ['<img src=x onerror=1>', 'v1 7', 'x'.repeat(33), '', 5, null, {}, ['v1'], 'v1.7\n', 'é'];
    for (const v of bad) {
      const b = parse({ ...prof, app: v, b: 'a1b2c3d4' }) as unknown as Record<string, unknown>;
      expect(b.name, JSON.stringify(v)).toBe('Ann');
      expect(b.app, JSON.stringify(v)).toBeUndefined();
      expect(b.b, JSON.stringify(v)).toBeUndefined(); // `b` alone is meaningless
    }
  });
  it('a bad build id is dropped, the tag stays; 32 characters are accepted, bounds are exact', () => {
    expect(parse({ ...prof, app: 'v1.7.1', b: '<x>' })).toMatchObject({ app: 'v1.7.1' });
    expect((parse({ ...prof, app: 'v1.7.1', b: '<x>' }) as unknown as Record<string, unknown>).b).toBeUndefined();
    expect((parse({ ...prof, app: 'a'.repeat(32) }) as unknown as Record<string, unknown>).app).toBe('a'.repeat(32));
    expect((parse({ ...prof, app: '1.0.0-rc.1+build!5' }) as unknown as Record<string, unknown>).app).toBeUndefined(); // '!' is outside the charset
    expect((parse({ ...prof, app: '1.0.0-rc.1+build5' }) as unknown as Record<string, unknown>).app).toBe('1.0.0-rc.1+build5');
  });
  it('unknown extra fields are ignored (what an old client does with `app`)', () => {
    expect(parse({ ...prof, future: { x: 1 } })).toMatchObject({ name: 'Ann' });
  });
});

describe('xfer body (direct transfer offer)', () => {
  const good = { v: 1, t: 'xfer', xferId: 'abcdefgh12345678', key: 'A'.repeat(43), name: 'big.iso', size: 5 * 1024 ** 3 };
  const dec = (o: unknown) => decodeBody(new TextEncoder().encode(JSON.stringify(o)));
  it('round trips and keeps only the known keys', () => {
    expect(dec({ ...good, extra: 'x' })).toEqual(good);
    expect(decodeBody(encodeBody(good as never))).toEqual(good);
  });
  it('malformed offers decode as unknown (never as a half-valid card)', () => {
    for (const bad of [{ ...good, xferId: 'short' }, { ...good, xferId: 'has space 1234' }, { ...good, key: 'x' }, { ...good, name: '' }, { ...good, name: 'n'.repeat(256) }, { ...good, size: -1 }, { ...good, size: 1.5 }, { ...good, size: 2 ** 60 }, { ...good, size: '5' }]) {
      expect(dec(bad)).toEqual({ v: 1, t: 'unknown' });
    }
  });
  it('previews with the file name, counts as a message, can be deleted', () => {
    expect(previewOf(good as never)).toBe('big.iso');
    expect(PREVIEWABLE.has('xfer')).toBe(true);
    expect(DELETABLE.has('xfer')).toBe(true);
  });
});

describe('pin body (ADR-013, PROTOCOL 5g)', () => {
  const ok = { v: 1, t: 'pin', id: ID, from: 'user-1', seq: 7, on: true, at: 1_700_000_000_000 };
  const unknown = { v: 1, t: 'unknown' };
  it('decodes a valid body exactly, round-trips, and accepts the boundaries', () => {
    expect(parse(ok)).toEqual(ok);
    expect(decodeBody(encodeBody(ok as never))).toEqual(ok);
    expect(parse({ ...ok, on: false })).toMatchObject({ on: false });
    expect(parse({ ...ok, seq: 1, at: 0 })).toMatchObject({ seq: 1, at: 0 });
    expect(parse({ ...ok, seq: 2 ** 31 - 1, at: Number.MAX_SAFE_INTEGER })).toMatchObject({ seq: 2 ** 31 - 1, at: Number.MAX_SAFE_INTEGER });
  });
  it('anything structurally wrong is unknown', () => {
    const bad: Record<string, unknown>[] = [
      { id: 'nope' }, { id: ID.toUpperCase() }, { id: 5 }, { id: undefined },
      { from: '' }, { from: 'a b' }, { from: 'x'.repeat(65) }, { from: 5 }, { from: undefined },
      { seq: 0 }, { seq: -1 }, { seq: 2 ** 31 }, { seq: 1.5 }, { seq: '7' }, { seq: null }, { seq: undefined },
      { on: 1 }, { on: 'true' }, { on: null }, { on: undefined },
      { at: -1 }, { at: 1.5 }, { at: Number.MAX_SAFE_INTEGER + 2 }, { at: '5' }, { at: null }, { at: undefined },
    ];
    for (const b of bad) expect(parse({ ...ok, ...b }), JSON.stringify(b)).toEqual(unknown);
    expect(parse({ v: 1, t: 'pin' })).toEqual(unknown);
    expect(parse(JSON.stringify(ok).replace('"at":1700000000000', '"at":1e999'))).toEqual(unknown);
  });
  it('reads only the five keys: extra keys (also __proto__) are dropped', () => {
    const raw = JSON.stringify(ok).replace('{', '{"__proto__":{"polluted":1},"constructor":{"x":1},"text":"snapshot","reply":{},');
    const got = parse(raw) as unknown as Record<string, unknown>;
    expect(got).toEqual(ok);
    expect(Object.keys(got).sort()).toEqual(['at', 'from', 'id', 'on', 'seq', 't', 'v']);
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('has weight 0: not previewable, deletable or reactable; PINNABLE is text, photo, file, voice and (ADR-015) the four card kinds', () => {
    expect(PREVIEWABLE.has('pin')).toBe(false);
    expect(DELETABLE.has('pin')).toBe(false);
    expect(REACTABLE.has('pin')).toBe(false);
    expect([...PINNABLE].sort()).toEqual(['article', 'file', 'photo', 'poll', 'text', 'todo', 'vnote', 'voice']);
    expect(previewOf(parse(ok))).toBe('');
  });
});

describe('group photo body (PROTOCOL 5h)', () => {
  const jpeg = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0x4a, 0x46, 1, 2, 3, 0xff, 0xd9));
  const ok = { v: 1, t: 'gphoto', avatar: jpeg, at: 1_700_000_000_000 };
  const unknown = { v: 1, t: 'unknown' };
  it('decodes a valid body and a removal (empty avatar), round-trips', () => {
    expect(parse(ok)).toEqual(ok);
    expect(decodeBody(encodeBody(ok as never))).toEqual(ok);
    expect(parse({ ...ok, avatar: '' })).toEqual({ ...ok, avatar: '' });
    expect(parse({ ...ok, at: 0 })).toMatchObject({ at: 0 });
  });
  it('anything malformed is unknown (not a JPEG, data URL, SVG, oversize, bad clock, missing keys)', () => {
    const bad: Record<string, unknown>[] = [
      { avatar: undefined }, { avatar: 5 }, { avatar: null }, { avatar: btoa('<svg onload=alert(1)>') }, { avatar: `data:image/jpeg;base64,${jpeg}` },
      { avatar: 'A'.repeat(AVATAR_MAX_B64 + 4) }, { avatar: 'abc' }, { avatar: jpeg.slice(0, -4) },
      { at: -1 }, { at: 1.5 }, { at: '5' }, { at: null }, { at: undefined }, { at: Number.MAX_SAFE_INTEGER + 2 },
    ];
    for (const b of bad) expect(parse({ ...ok, ...b }), JSON.stringify(b)).toEqual(unknown);
    expect(parse({ v: 1, t: 'gphoto' })).toEqual(unknown);
  });
  it('reads only its keys', () => {
    const got = parse({ ...ok, extra: 1, name: 'x' }) as unknown as Record<string, unknown>;
    expect(Object.keys(got).sort()).toEqual(['at', 'avatar', 't', 'v']);
  });
  it('is previewable (a service line in the chat list), not deletable or reactable', () => {
    expect(PREVIEWABLE.has('gphoto')).toBe(true);
    expect(DELETABLE.has('gphoto')).toBe(false);
    expect(REACTABLE.has('gphoto')).toBe(false);
  });
  it('meta photo (newcomer hand-over) needs a real photo and a clock; meta name is unchanged', () => {
    const m = { v: 1, t: 'meta', op: 'photo', avatar: jpeg, at: 5 };
    expect(parse(m)).toEqual(m);
    for (const b of [{ avatar: '' }, { avatar: 'zz' }, { at: -1 }, { at: undefined }, { avatar: undefined }]) expect(parse({ ...m, ...b }), JSON.stringify(b)).toBeNull();
    expect(parse({ v: 1, t: 'meta', op: 'name', name: 'G' })).toEqual({ v: 1, t: 'meta', op: 'name', name: 'G' });
    expect(parse({ v: 1, t: 'meta', op: 'other' })).toBeNull();
  });
});
