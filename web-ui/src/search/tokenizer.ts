/**
 * Tokenizer + folding for search (docs/SEARCH.md).
 *  - case folding, diacritics stripped (NFKD minus combining marks): e/é, й/и, ё/е, ї/і, ä/a ...
 *  - small explicit map for letters NFKD does not decompose: ß, æ, œ, ø, ł, đ, ı, Ukrainian є/ґ, Cyrillic ѣ ...
 *  - apostrophes inside a word are dropped (don't = dont, п'ять = пять)
 *  - words = runs of letters/digits; every emoji is its own token
 *  - CJK / kana / hangul runs: overlapping character bigrams plus unigrams (no dictionary needed)
 * Offsets always refer to the ORIGINAL string so snippets/highlights can be cut from the plaintext.
 */

export interface Token {
  /** Folded token (what the index stores). */
  term: string;
  /** Start / end (exclusive) offsets in the original string, UTF-16 code units. */
  start: number;
  end: number;
}

const SPECIAL: Record<string, string> = {
  'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ð': 'd', 'þ': 'th', 'ł': 'l', 'đ': 'd', 'ħ': 'h', 'ı': 'i', 'ĳ': 'ij',
  'і': 'и', 'є': 'е', 'ґ': 'г', 'ѣ': 'е', 'ѳ': 'ф', 'ў': 'у', // Ukrainian/Belarusian/old letters mapped to what a Russian keyboard types
  'ё': 'е', // also covered by NFKD, listed so the fold does not depend on normalization support
};

const RE_WORD = /[\p{L}\p{N}]/u;
const RE_MARK = /\p{M}/u;
const RE_APOS = /['’ʼ‘`´]/;
const RE_CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯ᄀ-ᇿ]/;
const RE_EMOJI = /\p{Extended_Pictographic}/u;
const RE_JOINER = /^(?:‍|️|︎|\p{Emoji_Modifier})$/u;

export const MAX_TOKEN_LEN = 40;
export const MAX_TOKENS_PER_DOC = 600;

/** Folds ONE code point (given as a string) to its index form; may return '' (a combining mark) or several chars. */
export function foldChar(ch: string): string {
  const lower = ch.toLowerCase();
  const sp = SPECIAL[lower];
  if (sp !== undefined) return sp;
  let out = '';
  // NFKD decomposes accented letters, compatibility forms (ﬁ, ², full-width) ; marks are removed afterwards.
  for (const c of lower.normalize('NFKD')) {
    if (RE_MARK.test(c)) continue;
    out += SPECIAL[c] ?? c;
  }
  return out;
}

/** Folds a whole string for comparisons (no tokenization). */
export function foldText(s: string): string {
  let out = '';
  for (const ch of s) out += foldChar(ch);
  return out;
}

type Cls = { k: 0 | 1 | 2 | 3 | 4 | 5 | 6; f: string };
// k: 0 separator, 1 word char (f = folded), 2 combining mark, 3 apostrophe, 4 emoji, 5 CJK, 6 emoji joiner/modifier
const cache = new Map<number, Cls>();
const SEP: Cls = { k: 0, f: '' };

function classify(cp: number): Cls {
  let c = cache.get(cp);
  if (c) return c;
  const ch = String.fromCodePoint(cp);
  if (RE_CJK.test(ch)) c = { k: 5, f: foldChar(ch) };
  else if (RE_WORD.test(ch)) {
    const f = foldChar(ch);
    c = f ? { k: 1, f } : SEP;
  } else if (RE_MARK.test(ch)) c = { k: 2, f: '' };
  else if (RE_APOS.test(ch)) c = { k: 3, f: '' };
  else if (RE_JOINER.test(ch)) c = { k: 6, f: '' };
  else if (RE_EMOJI.test(ch)) c = { k: 4, f: ch };
  else c = SEP;
  if (cache.size > 20000) cache.clear();
  cache.set(cp, c);
  return c;
}

/**
 * Tokenize `text` (message body or query). `max` bounds the number of tokens (index side).
 * Tokens come in text order (CJK unigrams/bigrams interleaved), duplicates are kept (callers count tf).
 */
export function tokenize(text: string, max = MAX_TOKENS_PER_DOC): Token[] {
  const out: Token[] = [];
  let word = '';
  let wStart = -1;
  let wEnd = -1;
  let cjk: { ch: string; start: number; end: number }[] = [];

  const flushWord = (): void => {
    if (word && word.length <= MAX_TOKEN_LEN) out.push({ term: word, start: wStart, end: wEnd });
    word = '';
    wStart = -1;
  };
  const flushCjk = (): void => {
    for (let i = 0; i < cjk.length; i++) {
      const a = cjk[i]!;
      out.push({ term: a.ch, start: a.start, end: a.end });
      const b = cjk[i + 1];
      if (b) out.push({ term: a.ch + b.ch, start: a.start, end: b.end });
    }
    cjk = [];
  };

  const n = text.length;
  let i = 0;
  while (i < n && out.length < max) {
    const cp = text.codePointAt(i)!;
    const len = cp > 0xffff ? 2 : 1;
    const next = i + len;
    const c = classify(cp);
    if (c.k === 5) {
      flushWord();
      cjk.push({ ch: c.f, start: i, end: next });
      i = next;
      continue;
    }
    if (cjk.length) flushCjk();
    if (c.k === 1) {
      if (wStart < 0) wStart = i;
      word += c.f;
      wEnd = next;
    } else if (c.k === 2) {
      if (wStart >= 0) wEnd = next; // stray combining mark glued to the word
    } else if (c.k === 3) {
      if (wStart >= 0 && next < n && classify(text.codePointAt(next)!).k === 1) wEnd = next; // apostrophe inside a word: skipped
      else flushWord();
    } else if (c.k === 4) {
      flushWord();
      let end = next;
      let zwj = false;
      while (end < n) {
        const cp2 = text.codePointAt(end)!;
        const k2 = classify(cp2).k;
        if (k2 !== 6 && !(zwj && k2 === 4)) break;
        zwj = cp2 === 0x200d;
        end += cp2 > 0xffff ? 2 : 1;
      }
      out.push({ term: c.f, start: i, end });
      i = end;
      continue;
    } else flushWord();
    i = next;
  }
  flushWord();
  if (cjk.length) flushCjk();
  return out.length > max ? out.slice(0, max) : out;
}

/** True when the term is made of CJK characters (bigram/unigram tokens). */
export const isCjkTerm = (t: string): boolean => t.length > 0 && RE_CJK.test(t[0]!);

/** Distinct terms with term frequency, in first-seen order. */
export function termFreqs(text: string): { terms: Map<string, number>; length: number } {
  const toks = tokenize(text);
  const terms = new Map<string, number>();
  for (const t of toks) terms.set(t.term, (terms.get(t.term) ?? 0) + 1);
  return { terms, length: toks.length };
}
