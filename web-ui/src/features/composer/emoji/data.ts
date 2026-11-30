import { EN, GROUP_IDS, type GroupId } from './en';

export type { GroupId };
export { GROUP_IDS };

/** Variation selector: ignored when emoji are compared, so `❤` and `❤️` are the same key. */
export const norm = (e: string): string => e.replace(/️/g, '');

export interface Item {
  /** Emoji exactly as inserted. */
  e: string;
  /** Lowercased keywords of all loaded languages, space separated. */
  kw: string;
}

function parse(table: string): [string, string][] {
  const out: [string, string][] = [];
  for (const line of table.split('\n')) {
    const i = line.indexOf(' ');
    if (i > 0) out.push([line.slice(0, i), line.slice(i + 1).toLowerCase()]);
  }
  return out;
}

export const GROUPS: { id: GroupId; items: Item[] }[] = GROUP_IDS.map((id) => ({ id, items: parse(EN[id]).map(([e, kw]) => ({ e, kw })) }));
export const ALL: Item[] = GROUPS.flatMap((g) => g.items);

/** Adds the keywords of another language table (ru / uk) to every known emoji; unknown emoji in the table are ignored. */
export function addKeywords(table: string): void {
  const by = new Map(ALL.map((it) => [norm(it.e), it] as const));
  for (const [e, kw] of parse(table)) {
    const it = by.get(norm(e));
    if (it && !it.kw.includes(kw)) it.kw += ` ${kw}`;
  }
}

/** Every whitespace separated word of the query must occur in the item's keywords (or be the emoji itself). */
export function search(query: string, limit = 150): Item[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/);
  const out: Item[] = [];
  for (const it of ALL) {
    if (words.every((w) => it.kw.includes(w) || it.e.includes(w))) {
      out.push(it);
      if (out.length >= limit) break;
    }
  }
  // whole-word / prefix matches first
  const rank = (it: Item): number => (words.every((w) => (` ${it.kw}`).includes(` ${w}`)) ? 0 : 1);
  return out.map((it, i) => ({ it, i })).sort((a, b) => rank(a.it) - rank(b.it) || a.i - b.i).map((x) => x.it);
}

const KEY = 'chat.emoji.recent';
export const MAX_RECENT = 32;

/** Recent emoji from localStorage; storage may be missing or full (private mode): then simply nothing. */
export function loadRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 32).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
export function pushRecent(e: string): void {
  try {
    const next = [e, ...loadRecent().filter((x) => x !== e)].slice(0, MAX_RECENT);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* no storage: the row just stays empty */
  }
}
