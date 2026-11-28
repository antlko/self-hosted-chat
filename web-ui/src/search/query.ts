/** Query parsing: words, "quoted phrases", prefix on the last word, CJK bigram queries. */
import { isCjkTerm, tokenize } from './tokenizer';

export interface QueryTerm {
  /** Folded term. */
  term: string;
  /** Match any indexed term starting with `term` (the word being typed). */
  prefix: boolean;
}
export interface ParsedQuery {
  /** Every term must match (AND). Phrase terms are part of this list too. */
  terms: QueryTerm[];
  /** Phrases (token sequences) that must additionally appear adjacent in the text (verified against the plaintext). */
  phrases: string[][];
  /** Raw query was empty / only separators. */
  empty: boolean;
}

export const MIN_PREFIX = 2;

function dropCoveredUnigrams(toks: string[]): string[] {
  // a CJK run produces u1 b12 u2 b23 u3 ...; a query wants only the bigrams (a lone character keeps its unigram)
  const out: string[] = [];
  let i = 0;
  while (i < toks.length) {
    if (!isCjkTerm(toks[i]!)) {
      out.push(toks[i++]!);
      continue;
    }
    let j = i;
    while (j < toks.length && isCjkTerm(toks[j]!)) j++;
    const run = toks.slice(i, j);
    const bi = run.filter((t) => t.length >= 2 && [...t].length === 2);
    out.push(...(bi.length ? bi : run));
    i = j;
  }
  return out;
}

export function parseQuery(raw: string): ParsedQuery {
  const terms: QueryTerm[] = [];
  const phrases: string[][] = [];
  // split into quoted and free parts
  const re = /"([^"]*)"|([^"]+)/g;
  let m: RegExpExecArray | null;
  const trailingSpace = /\s$/.test(raw);
  const endsInOpenQuote = (raw.match(/"/g) ?? []).length % 2 === 1;
  const parts: { text: string; quoted: boolean }[] = [];
  while ((m = re.exec(raw))) {
    if (m[1] !== undefined) parts.push({ text: m[1], quoted: true });
    else parts.push({ text: m[2]!, quoted: false });
  }
  if (endsInOpenQuote && parts.length) {
    // `"foo bar` with no closing quote: treat the tail as a phrase being typed
    const last = parts[parts.length - 1]!;
    const idx = raw.lastIndexOf('"');
    if (!last.quoted && idx >= 0 && raw.slice(idx + 1) === last.text) last.quoted = true;
  }
  for (let p = 0; p < parts.length; p++) {
    const part = parts[p]!;
    const toks = dropCoveredUnigrams(tokenize(part.text, 32).map((t) => t.term));
    if (!toks.length) continue;
    if (part.quoted) {
      if (toks.length > 1) phrases.push(toks);
      toks.forEach((term) => terms.push({ term, prefix: false }));
      continue;
    }
    toks.forEach((term, i) => {
      const last = p === parts.length - 1 && i === toks.length - 1 && !trailingSpace && !endsInOpenQuote;
      terms.push({ term, prefix: last && [...term].length >= MIN_PREFIX && !isCjkTerm(term) });
    });
  }
  // de-duplicate identical terms (keep the prefix flag if any)
  const seen = new Map<string, QueryTerm>();
  for (const t of terms) {
    const k = t.term;
    const prev = seen.get(k);
    if (!prev) seen.set(k, { ...t });
    else prev.prefix = prev.prefix || t.prefix;
  }
  return { terms: [...seen.values()], phrases, empty: seen.size === 0 };
}
