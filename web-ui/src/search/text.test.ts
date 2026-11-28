import { describe, expect, it } from 'vitest';
import { parseQuery } from './query';
import { highlight, snippet, textOfBody, verifyPhrases } from './text';

const hits = (segs: { text: string; hit: boolean }[]): string[] => segs.filter((s) => s.hit).map((s) => s.text);

describe('text helpers', () => {
  it('textOfBody', () => {
    expect(textOfBody({ v: 1, t: 'text', text: 'hi' })).toBe('hi');
    expect(textOfBody({ t: 'photo', caption: 'sunset' })).toBe('sunset');
    expect(textOfBody({ t: 'file', name: 'plan.pdf', caption: 'q3' })).toBe('plan.pdf q3');
    expect(textOfBody({ t: 'voice' })).toBeNull();
    expect(textOfBody(null)).toBeNull();
  });
  it('phrase verification needs adjacency and order', () => {
    const q = parseQuery('"good morning"');
    expect(verifyPhrases('Good, MORNING everyone', q)).toBe(true);
    expect(verifyPhrases('morning good', q)).toBe(false);
    expect(verifyPhrases('good very morning', q)).toBe(false);
    expect(verifyPhrases('anything', parseQuery('plain'))).toBe(true);
  });
  it('highlights folded matches inside the ORIGINAL text (case, ё, prefix)', () => {
    expect(hits(highlight('Всё ЁЛКА горит', parseQuery('елка ')))).toEqual(['ЁЛКА']);
    expect(hits(highlight('hello help helmet', parseQuery('hel')))).toEqual(['hello', 'help', 'helmet']);
    expect(hits(highlight('hello world', parseQuery('hel ')))).toEqual([]);
  });
  it('typo matches are highlighted only when fuzzy', () => {
    expect(hits(highlight('say hello now', parseQuery('helllo '), true))).toEqual(['hello']);
    expect(hits(highlight('say hello now', parseQuery('helllo '), false))).toEqual([]);
  });
  it('snippet windows around the first hit with ellipsis flags', () => {
    const text = 'lorem ipsum '.repeat(30) + 'needle here ' + 'dolor sit '.repeat(30);
    const s = snippet(text, parseQuery('needle '), { radius: 40 });
    expect(s.leading && s.trailing).toBe(true);
    expect(hits(s.segs)).toEqual(['needle']);
    expect(s.segs.map((x) => x.text).join('').length).toBeLessThan(120);
    const short = snippet('tiny needle', parseQuery('needle '));
    expect(short.leading || short.trailing).toBe(false);
  });
  it('CJK bigram highlight merges overlaps', () => {
    expect(hits(highlight('我爱你好世界', parseQuery('你好世界')))).toEqual(['你好世界']);
  });
});
