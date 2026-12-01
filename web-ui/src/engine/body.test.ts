import { describe, expect, it } from 'vitest';
import { decodeBody, encodeBody, MAX_FWD_NAME, normalizeExtras, sanitizeFwdName, type TextBody } from './body';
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
