/** Plaintext-side helpers (main thread only): what to index from a message, phrase verification, snippets and highlights. */
import { fuzzyOk, withinOne } from './editdistance';
import type { ParsedQuery } from './query';
import { isCjkTerm, tokenize } from './tokenizer';

/** The searchable text of a message body (text, photo caption, file name); null = nothing to index. */
export function textOfBody(body: unknown): string | null {
  const b = body as { t?: string; text?: unknown; caption?: unknown; name?: unknown } | null;
  if (!b || typeof b !== 'object') return null;
  if (b.t === 'text' && typeof b.text === 'string') return b.text;
  if ((b.t === 'photo' || b.t === 'file') && (typeof b.caption === 'string' || typeof b.name === 'string')) {
    return [typeof b.name === 'string' ? b.name : '', typeof b.caption === 'string' ? b.caption : ''].filter(Boolean).join(' ');
  }
  // cards (ADR-015): what the sender wrote; later `set` / `add` edits are not re-indexed. vnote and the hidden event rows have no text.
  const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : []);
  const c = body as { title?: unknown; items?: unknown; q?: unknown; opts?: unknown; md?: unknown };
  if (b.t === 'todo' && Array.isArray(c.items)) {
    const items = (c.items as unknown[]).map((i) => (i && typeof i === 'object' && typeof (i as { text?: unknown }).text === 'string' ? (i as { text: string }).text : ''));
    return [typeof c.title === 'string' ? c.title : '', ...items].filter(Boolean).join(' ');
  }
  if (b.t === 'poll' && typeof c.q === 'string') return [c.q, ...strs(c.opts)].join(' ');
  if (b.t === 'article' && typeof c.title === 'string' && typeof c.md === 'string') return `${c.title} ${c.md.slice(0, ARTICLE_INDEX_CHARS)}`;
  return null;
}

/** Characters of an article body that are indexed (ADR-015). */
export const ARTICLE_INDEX_CHARS = 20000;

export type Matcher = (term: string) => boolean;

export function makeMatcher(q: ParsedQuery, fuzzy: boolean): Matcher {
  const exact = new Set<string>();
  const prefixes: string[] = [];
  const typo: { term: string; prefix: boolean }[] = [];
  for (const t of q.terms) {
    exact.add(t.term);
    if (t.prefix) prefixes.push(t.term);
    if (fuzzy && fuzzyOk(t.term)) typo.push(t);
  }
  return (term) => {
    if (exact.has(term)) return true;
    for (const p of prefixes) if (term.startsWith(p)) return true;
    for (const t of typo) if (withinOne(term, t.term) || (t.prefix && term.length > t.term.length && withinOne(term.slice(0, t.term.length), t.term))) return true;
    return false;
  };
}

/** True when every quoted phrase occurs as adjacent tokens (CJK phrases fall back to the AND the index already proved). */
export function verifyPhrases(text: string, q: ParsedQuery): boolean {
  if (!q.phrases.length) return true;
  const toks = tokenize(text, 4000).map((t) => t.term);
  return q.phrases.every((p) => {
    if (p.some(isCjkTerm)) return true;
    for (let i = 0; i + p.length <= toks.length; i++) {
      let ok = true;
      for (let j = 0; j < p.length; j++) if (toks[i + j] !== p[j]) ok = false;
      if (ok) return true;
    }
    return false;
  });
}

export interface Seg {
  text: string;
  hit: boolean;
}

function cut(text: string, ranges: [number, number][]): Seg[] {
  const out: Seg[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) out.push({ text: text.slice(at, a), hit: false });
    out.push({ text: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

function hitRanges(text: string, m: Matcher): [number, number][] {
  const r: [number, number][] = [];
  for (const t of tokenize(text, 4000)) {
    if (!m(t.term)) continue;
    const last = r[r.length - 1];
    if (last && t.start < last[1]) last[1] = Math.max(last[1], t.end); // overlapping CJK bigrams merge
    else r.push([t.start, t.end]);
  }
  return r;
}

/** Whole text split into highlighted / plain segments (in-chat view). */
export function highlight(text: string, q: ParsedQuery, fuzzy = false): Seg[] {
  return cut(text, hitRanges(text, makeMatcher(q, fuzzy)));
}

export interface Snippet {
  segs: Seg[];
  leading: boolean;
  trailing: boolean;
}

/** A window of ~2*radius characters around the first match; every match inside is highlighted. */
export function snippet(text: string, q: ParsedQuery, opts: { radius?: number; fuzzy?: boolean } = {}): Snippet {
  const radius = opts.radius ?? 60;
  const flat = text.replace(/\s+/g, ' ');
  const ranges = hitRanges(flat, makeMatcher(q, !!opts.fuzzy));
  if (flat.length <= radius * 2 + 20) return { segs: cut(flat, ranges), leading: false, trailing: false };
  const first = ranges[0]?.[0] ?? 0;
  let a = Math.max(0, first - radius);
  let b = Math.min(flat.length, first + radius);
  // snap to word boundaries
  if (a > 0) {
    const sp = flat.indexOf(' ', a);
    if (sp >= 0 && sp < first) a = sp + 1;
  }
  if (b < flat.length) {
    const sp = flat.lastIndexOf(' ', b);
    if (sp > first) b = sp;
  }
  const inWin = ranges.filter(([x, y]) => x >= a && y <= b);
  const win = flat.slice(a, b);
  return { segs: cut(win, inWin.map(([x, y]) => [x - a, y - a] as [number, number])), leading: a > 0, trailing: b < flat.length };
}
