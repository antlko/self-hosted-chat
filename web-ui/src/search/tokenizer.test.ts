import { describe, expect, it } from 'vitest';
import { parseQuery } from './query';
import { foldText, tokenize } from './tokenizer';
import { withinOne } from './editdistance';

const terms = (s: string): string[] => tokenize(s).map((t) => t.term);

describe('folding', () => {
  it('lower-cases and strips diacritics (Latin)', () => {
    expect(terms('Café ÉCOLE Zażółć naïve Straße')).toEqual(['cafe', 'ecole', 'zazolc', 'naive', 'strasse']);
  });
  it('folds Cyrillic: ё/е, й/и, case', () => {
    expect(terms('Ёлка ЁЖИК Йод')).toEqual(['елка', 'ежик', 'иод']);
    expect(foldText('Всё')).toBe(foldText('все'));
  });
  it('folds Ukrainian letters so a Russian keyboard finds them', () => {
    expect(terms('Україна ЇЖАК Європа ґанок')).toEqual(['украина', 'ижак', 'европа', 'ганок']);
  });
  it('drops apostrophes inside words (both kinds)', () => {
    expect(terms("don't п'ять п’ять it's")).toEqual(['dont', 'пять', 'пять', 'its']);
    expect(terms("'quoted' word")).toEqual(['quoted', 'word']);
  });
  it('compatibility forms: ligatures, full-width, superscripts', () => {
    expect(terms('ﬁnal ＡＢＣ x²')).toEqual(['final', 'abc', 'x2']);
  });
});

describe('tokenization', () => {
  it('splits on punctuation and keeps numbers', () => {
    expect(terms('Hello, world! 42-times; a.b@c.io')).toEqual(['hello', 'world', '42', 'times', 'a', 'b', 'c', 'io']);
  });
  it('emoji are tokens (ZWJ sequences stay one), text around them splits', () => {
    expect(terms('great😀job 👨‍👩‍👧 ❤️')).toEqual(['great', '😀', 'job', '👨', '❤']);
    const t = tokenize('hi 👨‍👩‍👧 x');
    expect(t[1]!.end - t[1]!.start).toBe('👨‍👩‍👧'.length);
  });
  it('CJK: unigrams + overlapping bigrams', () => {
    expect(terms('你好世界')).toEqual(['你', '你好', '好', '好世', '世', '世界', '界']);
    expect(terms('hello 世界')).toEqual(['hello', '世', '世界', '界']);
    expect(terms('こんにちは')).toContain('にち');
  });
  it('offsets point into the original text', () => {
    const s = 'Ёлка, п’ять and Ёж';
    for (const t of tokenize(s)) expect(foldText(s.slice(t.start, t.end).replace(/[’']/g, ''))).toBe(t.term);
  });
  it('drops absurdly long tokens and bounds the token count', () => {
    expect(terms('a'.repeat(60) + ' ok')).toEqual(['ok']);
    expect(tokenize('w '.repeat(2000)).length).toBeLessThanOrEqual(600);
  });
  it('handles empty / punctuation-only / lone surrogates without throwing', () => {
    expect(terms('')).toEqual([]);
    expect(terms('?!... --- ')).toEqual([]);
    expect(() => tokenize('a\ud800b')).not.toThrow();
  });
});

describe('query parsing', () => {
  it('last word is a prefix unless the query ends with a space', () => {
    expect(parseQuery('hel wor').terms).toEqual([{ term: 'hel', prefix: false }, { term: 'wor', prefix: true }]);
    expect(parseQuery('hel wor ').terms.map((t) => t.prefix)).toEqual([false, false]);
  });
  it('single letters are never prefix-expanded', () => {
    expect(parseQuery('a').terms).toEqual([{ term: 'a', prefix: false }]);
  });
  it('quoted phrase = exact terms + phrase constraint', () => {
    const p = parseQuery('"good morning" sun');
    expect(p.phrases).toEqual([['good', 'morning']]);
    expect(p.terms.map((t) => t.term)).toEqual(['good', 'morning', 'sun']);
    expect(p.terms.find((t) => t.term === 'morning')!.prefix).toBe(false);
    expect(p.terms.find((t) => t.term === 'sun')!.prefix).toBe(true);
  });
  it('CJK query uses bigrams only', () => {
    expect(parseQuery('世界').terms.map((t) => t.term)).toEqual(['世界']);
    expect(parseQuery('世').terms.map((t) => t.term)).toEqual(['世']);
  });
  it('empty', () => {
    expect(parseQuery('  ?! ').empty).toBe(true);
  });
});

describe('edit distance 1', () => {
  it('substitution, insertion, deletion, transposition', () => {
    expect(withinOne('hello', 'hallo')).toBe(true);
    expect(withinOne('hello', 'helo')).toBe(true);
    expect(withinOne('hello', 'helllo')).toBe(true);
    expect(withinOne('hello', 'hlelo')).toBe(true);
    expect(withinOne('hello', 'hello')).toBe(false);
    expect(withinOne('hello', 'hxllx')).toBe(false);
    expect(withinOne('hello', 'hell0o1')).toBe(false);
  });
});
