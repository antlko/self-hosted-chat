/**
 * Markdown subset parser for articles (ADR-015). Pure and hand-written: input is untrusted text (the sender is not trusted), output is a small AST
 * that the renderer turns into Preact elements. Nothing here produces HTML and nothing is ever fetched.
 *
 * Safety rules, all enforced here (see parse.test.ts / fuzz.test.ts):
 *  - links: only http / https / mailto (checked with `new URL`) or an in-article `#anchor`; anything else stays plain text;
 *  - images are never an element: `![alt](url)` becomes an `img` NODE that the renderer draws as an "Image: alt" chip (a link only for https);
 *  - raw HTML tags are dropped, their text content is kept;
 *  - caps: container nesting 8, inline nesting 8, 20 000 nodes, lists nested 3, input 200 000 chars. Exceeding any cap makes `parseMarkdown` return
 *    null and the caller shows the raw text;
 *  - linear time: no backtracking regular expressions; every scan is bounded (a failed scan never restarts inside the range it already read).
 */

export type Inline =
  | { t: 'text'; s: string }
  | { t: 'br' }
  | { t: 'code'; s: string }
  | { t: 'em' | 'strong' | 'del'; c: Inline[] }
  | { t: 'a'; href: string; anchor?: boolean; c: Inline[] }
  | { t: 'img'; alt: string; href?: string };

export type Align = 'l' | 'c' | 'r' | null;
export interface ListItem {
  /** '[ ]' / '[x]' task marker: false = open, true = done, undefined = not a task */
  task?: boolean;
  c: Block[];
}
export type Block =
  | { t: 'h'; level: 2 | 3 | 4; slug: string; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'code'; lang: string; s: string }
  | { t: 'quote'; c: Block[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { t: 'hr' }
  | { t: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] };

export const LIMITS = { depth: 8, inlineDepth: 8, nodes: 20000, listDepth: 3, chars: 200_000, urlLen: 2048 } as const;

class Abort extends Error {}
const ABORT = new Abort('cap');

// ---- links -------------------------------------------------------------------------------------------------------------------------------

/** The normalized URL when it is http(s) or mailto, else null. Relative, `javascript:`, `data:`, `blob:`, `file:` ... all null. */
export function safeHref(raw: string): string | null {
  const s = raw.trim();
  if (!s || s.length > LIMITS.urlLen) return null;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return null;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return null;
    if (u.protocol !== 'mailto:' && !u.hostname) return null;
    return u.href;
  } catch {
    return null;
  }
}

// ---- inline ------------------------------------------------------------------------------------------------------------------------------

type Item = { k: 'x'; s: string } | { k: 'n'; node: Inline; d: number } | { k: 'd'; ch: string; n: number; open: boolean } | { k: 'b'; img: boolean };

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '\u00a9', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026' };
const PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const isWs = (c: string | undefined): boolean => c === undefined || c === ' ' || c === '\n' || c === '\t' || c === '\u00a0' || c === '\r';
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
/** Characters that need a look in the inline scanner (everything else is copied in one slice). */
const SPECIAL = new Uint8Array(128);
for (const ch of '\\`*_~[]!<&h\n') SPECIAL[ch.charCodeAt(0)] = 1;

interface Ctx {
  n: number;
}
const bump = (cx: Ctx, by = 1): void => {
  cx.n += by;
  if (cx.n > LIMITS.nodes) throw ABORT;
};

function toText(it: Item): string {
  return it.k === 'x' ? it.s : it.k === 'd' ? it.ch.repeat(it.n) : it.k === 'b' ? (it.img ? '![' : '[') : '';
}
/** Items -> inline nodes: delimiters / brackets that never paired become text, neighbouring text is merged. */
function flatten(items: Item[], cx: Ctx): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      bump(cx);
      out.push({ t: 'text', s: buf });
      buf = '';
    }
  };
  for (const it of items) {
    if (it.k === 'n') {
      flush();
      out.push(it.node);
    } else buf += toText(it);
  }
  flush();
  return out;
}
const depthOf = (items: Item[]): number => {
  let d = 0;
  for (const it of items) if (it.k === 'n' && it.d > d) d = it.d;
  return d;
};
function stripLinks(list: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const n of list) {
    if (n.t === 'a') out.push(...stripLinks(n.c));
    else if (n.t === 'em' || n.t === 'strong' || n.t === 'del') out.push({ ...n, c: stripLinks(n.c) });
    else out.push(n);
  }
  return out;
}
export function plainOf(list: readonly Inline[]): string {
  let s = '';
  for (const n of list) {
    if (n.t === 'text' || n.t === 'code') s += n.s;
    else if (n.t === 'br') s += ' ';
    else if (n.t === 'img') s += n.alt;
    else s += plainOf(n.c);
  }
  return s;
}

/** Destination of `](...)` starting at `i` (just after the `(`): [href, index after `)`] or null. Stops at whitespace, brackets and control characters. */
function scanDest(src: string, i: number): [string, number] | null {
  const n = src.length;
  const end = Math.min(n, i + LIMITS.urlLen + 400);
  let j = i;
  while (j < end && (src[j] === ' ' || src[j] === '\t')) j++;
  let dest: string;
  if (src[j] === '<') {
    const k = src.indexOf('>', j + 1);
    if (k < 0 || k > end) return null;
    dest = src.slice(j + 1, k);
    if (dest.includes('\n') || dest.includes('<')) return null;
    j = k + 1;
  } else {
    const st = j;
    let par = 0;
    for (; j < end; j++) {
      const c = src[j]!;
      if (c === '(') {
        if (++par > 3) return null;
      } else if (c === ')') {
        if (par === 0) break;
        par--;
      } else if (c === ' ' || c === '\t' || c === '\n' || c === '[' || c === ']' || c < ' ') break;
    }
    dest = src.slice(st, j);
  }
  while (j < end && (src[j] === ' ' || src[j] === '\t')) j++;
  if (src[j] === '"' || src[j] === "'") {
    const q = src[j]!;
    const k = src.indexOf(q, j + 1);
    if (k < 0 || k > j + 300) return null;
    j = k + 1;
    while (j < end && (src[j] === ' ' || src[j] === '\t')) j++;
  }
  return src[j] === ')' ? [dest, j + 1] : null;
}

/** Inline parse of one text (a paragraph, a heading, a table cell). Throws Abort past a cap. */
function parseInline(src: string, cx: Ctx): Inline[] {
  const n = src.length;
  const out: Item[] = [];
  const stk: Record<string, number[]> = { '*': [], _: [], '~': [], '[': [] };
  let buf = '';
  const flush = () => {
    if (buf) {
      out.push({ k: 'x', s: buf });
      buf = '';
    }
  };
  /** Drops every stack entry that points above `idx` (those items were just wrapped into a node). */
  const cut = (idx: number) => {
    for (const k in stk) {
      const s = stk[k]!;
      while (s.length && s[s.length - 1]! > idx) s.pop();
    }
  };
  // backtick runs: [start, length] of every maximal run, with a cursor per length, so a closer is found in amortized O(1)
  let runs: Map<number, number[]> | null = null;
  const cursor = new Map<number, number>();
  const buildRuns = () => {
    runs = new Map();
    for (let p = 0; p < n; ) {
      if (src.charCodeAt(p) !== 96) {
        p++;
        continue;
      }
      let q = p;
      while (q < n && src.charCodeAt(q) === 96) q++;
      const l = q - p;
      const a = runs.get(l);
      if (a) a.push(p);
      else runs.set(l, [p]);
      p = q;
    }
  };
  const closerOf = (from: number, len: number): number => {
    if (!runs) buildRuns();
    const a = runs!.get(len);
    if (!a) return -1;
    let c = cursor.get(len) ?? 0;
    while (c < a.length && a[c]! < from) c++;
    cursor.set(len, c);
    return c < a.length ? a[c]! : -1;
  };
  const pushNode = (node: Inline, d = 1) => {
    flush();
    bump(cx);
    out.push({ k: 'n', node, d });
  };

  let i = 0;
  while (i < n) {
    // plain run
    let j = i;
    while (j < n) {
      const c = src.charCodeAt(j);
      if (c < 128 && SPECIAL[c]) {
        // `h` only starts a bare URL; `!` only before `[`
        if (c === 104 && !(src.startsWith('http://', j) || src.startsWith('https://', j))) {
          j++;
          continue;
        }
        break;
      }
      j++;
    }
    if (j > i) {
      buf += src.slice(i, j);
      i = j;
      if (i >= n) break;
    }
    const ch = src[i]!;
    if (ch === '\\') {
      const nx = src[i + 1];
      if (nx === '\n') {
        pushNode({ t: 'br' });
        i += 2;
      } else if (nx !== undefined && PUNCT.includes(nx)) {
        buf += nx;
        i += 2;
      } else {
        buf += '\\';
        i++;
      }
    } else if (ch === '\n') {
      let e = buf.length; // trailing spaces before a line break: a manual backwards trim (a `/ +$/` regex is quadratic on a long run of spaces)
      while (e > 0 && buf.charCodeAt(e - 1) === 32) e--;
      if (e < buf.length) buf = buf.slice(0, e);
      pushNode({ t: 'br' });
      i++;
      while (src[i] === ' ') i++;
    } else if (ch === '`') {
      let e = i;
      while (e < n && src.charCodeAt(e) === 96) e++;
      const len = e - i;
      const q = closerOf(e, len);
      if (q < 0) {
        buf += src.slice(i, e);
        i = e;
      } else {
        let s = src.slice(e, q).replace(/\n/g, ' ');
        if (s.length > 2 && s.startsWith(' ') && s.endsWith(' ') && s.trim()) s = s.slice(1, -1);
        pushNode({ t: 'code', s });
        i = q + len;
      }
    } else if (ch === '*' || ch === '_' || ch === '~') {
      let e = i;
      while (e < n && src[e] === ch) e++;
      const cnt = e - i;
      const prev = src[i - 1];
      const next = src[e];
      let canOpen = !isWs(next);
      let canClose = !isWs(prev);
      if (ch === '_') {
        canOpen = canOpen && !isWord(prev);
        canClose = canClose && !isWord(next);
      }
      if (ch === '~' && cnt !== 2) {
        buf += src.slice(i, e);
        i = e;
        continue;
      }
      let rem = cnt;
      flush();
      while (rem > 0 && canClose) {
        const s = stk[ch]!;
        const oi = s[s.length - 1];
        if (oi === undefined) break;
        const op = out[oi] as Extract<Item, { k: 'd' }>;
        const use = ch === '~' ? (op.n >= 2 && rem >= 2 ? 2 : 0) : op.n >= 2 && rem >= 2 ? 2 : 1;
        if (!use) break;
        const kids = out.splice(oi + 1);
        cut(oi);
        const d = depthOf(kids) + 1;
        if (d > LIMITS.inlineDepth) throw ABORT;
        bump(cx);
        const node: Inline = { t: ch === '~' ? 'del' : use === 2 ? 'strong' : 'em', c: flatten(kids, cx) };
        op.n -= use;
        rem -= use;
        if (op.n === 0) {
          out.pop();
          s.pop();
        }
        out.push({ k: 'n', node, d });
      }
      if (rem > 0) {
        if (canOpen) {
          out.push({ k: 'd', ch, n: rem, open: true });
          stk[ch]!.push(out.length - 1);
        } else buf += ch.repeat(rem);
      }
      i = e;
    } else if (ch === '!' || ch === '[') {
      if (ch === '!' && src[i + 1] !== '[') {
        buf += '!';
        i++;
        continue;
      }
      flush();
      out.push({ k: 'b', img: ch === '!' });
      stk['[']!.push(out.length - 1);
      i += ch === '!' ? 2 : 1;
    } else if (ch === ']') {
      const s = stk['[']!;
      const oi = s[s.length - 1];
      if (oi === undefined) {
        buf += ']';
        i++;
        continue;
      }
      const dest = src[i + 1] === '(' ? scanDest(src, i + 2) : null;
      if (!dest) {
        buf += ']';
        i++;
        continue;
      }
      flush();
      const op = out[oi] as Extract<Item, { k: 'b' }>;
      const kids = out.splice(oi + 1);
      out.pop(); // the bracket itself
      cut(oi - 1);
      const d = depthOf(kids) + 1;
      if (d > LIMITS.inlineDepth) throw ABORT;
      const inner = flatten(kids, cx);
      const raw = dest[0].trim();
      if (op.img) {
        const href = safeHref(raw);
        pushNode({ t: 'img', alt: plainOf(inner).slice(0, 200), ...(href && href.startsWith('https:') ? { href } : {}) });
      } else {
        const anchor = raw.startsWith('#') && raw.length > 1 && raw.length <= 200;
        const href = anchor ? raw.slice(1) : safeHref(raw);
        if (href) pushNode({ t: 'a', href, ...(anchor ? { anchor: true } : {}), c: stripLinks(inner) }, d);
        else out.push(...inner.map((x): Item => ({ k: 'n', node: x, d: 1 }))); // unsafe or relative target: the text stays, the link goes
        stk['['] = []; // links never contain links: older openers are dead
      }
      i = dest[1];
    } else if (ch === '<') {
      const rest5 = src.slice(i + 1, i + 9).toLowerCase();
      if (rest5.startsWith('http://') || rest5.startsWith('https://') || rest5.startsWith('mailto:')) {
        const k = src.indexOf('>', i + 1);
        const url = k > 0 && k - i < LIMITS.urlLen ? src.slice(i + 1, k) : '';
        const href = url && !/\s|</.test(url) ? safeHref(url) : null;
        if (href) {
          pushNode({ t: 'a', href, c: [{ t: 'text', s: url }] });
          i = k + 1;
          continue;
        }
      }
      const c1 = src[i + 1];
      if (c1 !== undefined && (/[A-Za-z]/.test(c1) || c1 === '/' || c1 === '!' || c1 === '?')) {
        // a tag: drop it (bounded scan that stops at the next `<`)
        let k = i + 1;
        const end = Math.min(n, i + 400);
        while (k < end && src[k] !== '>' && src[k] !== '<') k++;
        if (src[k] === '>') {
          i = k + 1;
          continue;
        }
      }
      buf += '<';
      i++;
    } else if (ch === '&') {
      const semi = src.indexOf(';', i + 1);
      let done = false;
      if (semi > 0 && semi - i <= 10) {
        const name = src.slice(i + 1, semi);
        let rep: string | undefined = ENT[name];
        if (rep === undefined && name[0] === '#' && name.length > 1) {
          const cp = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : /^\d+$/.test(name.slice(1)) ? parseInt(name.slice(1), 10) : NaN;
          if (Number.isInteger(cp) && cp > 31 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) && cp !== 0x7f) rep = String.fromCodePoint(cp);
        }
        if (rep !== undefined) {
          buf += rep;
          i = semi + 1;
          done = true;
        }
      }
      if (!done) {
        buf += '&';
        i++;
      }
    } else if (ch === 'h') {
      // bare URL (the scanner stopped here only for http:// or https://)
      let e = i;
      while (e < n && !isWs(src[e]) && src[e] !== '<' && src[e] !== '>' && src[e] !== '[' && src[e] !== ']' && e - i < LIMITS.urlLen + 1) e++;
      while (e > i && '.,;:!?\'"*_~'.includes(src[e - 1]!)) e--;
      let url = src.slice(i, e);
      if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
      const href = safeHref(url);
      if (href && prevIsBoundary(src, i)) {
        pushNode({ t: 'a', href, c: [{ t: 'text', s: url }] });
        i += url.length;
      } else {
        buf += 'h';
        i++;
      }
    } else {
      buf += ch;
      i++;
    }
  }
  flush();
  const top = flatten(out, cx);
  return top;
}
const prevIsBoundary = (src: string, i: number): boolean => i === 0 || !isWord(src[i - 1]);

// ---- blocks ------------------------------------------------------------------------------------------------------------------------------

const indentOf = (l: string): number => {
  let k = 0;
  while (k < l.length && l.charCodeAt(k) === 32) k++;
  return k;
};
const blank = (l: string): boolean => l.trim() === '';

function fenceOf(l: string): { ch: string; n: number; info: string } | null {
  const ind = indentOf(l);
  if (ind > 3) return null;
  const ch = l[ind];
  if (ch !== '`' && ch !== '~') return null;
  let e = ind;
  while (l[e] === ch) e++;
  if (e - ind < 3) return null;
  const info = l.slice(e).trim();
  if (ch === '`' && info.includes('`')) return null;
  return { ch, n: e - ind, info };
}
function headingOf(l: string): { level: number; text: string } | null {
  const ind = indentOf(l);
  if (ind > 3 || l[ind] !== '#') return null;
  let e = ind;
  while (l[e] === '#') e++;
  const level = e - ind;
  if (level > 6 || (e < l.length && l[e] !== ' ' && l[e] !== '\t')) return null;
  let text = l.slice(e).trim();
  let k = text.length;
  while (k > 0 && text[k - 1] === '#') k--;
  if (k < text.length && (k === 0 || text[k - 1] === ' ')) text = text.slice(0, k).trim();
  return { level, text };
}
function isHr(l: string): boolean {
  const ind = indentOf(l);
  if (ind > 3) return false;
  const ch = l[ind];
  if (ch !== '-' && ch !== '*' && ch !== '_') return false;
  let count = 0;
  for (let k = ind; k < l.length; k++) {
    const c = l[k];
    if (c === ch) count++;
    else if (c !== ' ' && c !== '\t') return false;
  }
  return count >= 3;
}
const isQuote = (l: string): boolean => indentOf(l) <= 3 && l[indentOf(l)] === '>';
interface Marker {
  ordered: boolean;
  start: number;
  /** column where the item's content starts */
  content: number;
  /** indentation a continuation line needs */
  width: number;
  empty: boolean;
}
function markerOf(l: string): Marker | null {
  const ind = indentOf(l);
  if (ind > 3) return null;
  const c = l[ind];
  let e = ind;
  let ordered = false;
  let start = 1;
  if (c === '-' || c === '*' || c === '+') e = ind + 1;
  else if (c !== undefined && c >= '0' && c <= '9') {
    while (e < l.length && e - ind < 10 && l[e]! >= '0' && l[e]! <= '9') e++;
    if (e - ind > 9 || (l[e] !== '.' && l[e] !== ')')) return null;
    start = parseInt(l.slice(ind, e), 10);
    ordered = true;
    e++;
  } else return null;
  if (e < l.length && l[e] !== ' ' && l[e] !== '\t') return null;
  let sp = 0;
  while (e + sp < l.length && l[e + sp] === ' ') sp++;
  const empty = e + sp >= l.length;
  const content = empty || sp > 4 ? e + 1 : e + sp;
  return { ordered, start, content, width: Math.max(content, ind + 2), empty };
}
function splitRow(l: string): string[] | null {
  if (!l.includes('|')) return null;
  const cells: string[] = [];
  let cur = '';
  let s = l.trim();
  if (s.startsWith('|')) s = s.slice(1);
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!;
    if (c === '\\' && s[k + 1] === '|') {
      cur += '|';
      k++;
    } else if (c === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim() || !l.trim().endsWith('|')) cells.push(cur.trim());
  return cells;
}
function alignOf(cell: string): Align | undefined {
  const l = cell.startsWith(':');
  const r = cell.endsWith(':') && cell.length > 1;
  const mid = cell.slice(l ? 1 : 0, r ? -1 : undefined);
  if (!mid || [...mid].some((c) => c !== '-')) return undefined;
  return l && r ? 'c' : r ? 'r' : l ? 'l' : null;
}
const MAX_COLS = 20;
/** More rows than this and the whole document is shown as raw text (a table is at most 20 x 300 cells, every cell counts against the node cap). */
export const MAX_TABLE_ROWS = 300;
function tableAt(lines: string[], i: number): { head: string[]; align: Align[] } | null {
  const h = lines[i]!;
  const d = lines[i + 1];
  if (d === undefined || !h.includes('|') || !d.includes('-')) return null;
  const head = splitRow(h);
  const dl = splitRow(d);
  if (!head || !dl || head.length !== dl.length || head.length > MAX_COLS || head.length === 0) return null;
  const align: Align[] = [];
  for (const c of dl) {
    const a = alignOf(c);
    if (a === undefined) return null;
    align.push(a);
  }
  return { head, align };
}

interface BCtx extends Ctx {
  slugs: Map<string, number>;
}
const slugOf = (text: string, cx: BCtx): string => {
  let s = '';
  for (const ch of text.toLowerCase()) {
    if (/[\p{L}\p{N}]/u.test(ch)) s += ch;
    else if ((ch === ' ' || ch === '-' || ch === '_') && s && !s.endsWith('-')) s += '-';
    if (s.length >= 80) break;
  }
  s = s.replace(/-+$/, '') || 'section';
  const c = cx.slugs.get(s) ?? 0;
  cx.slugs.set(s, c + 1);
  return c ? `${s}-${c}` : s;
};

/** A line that interrupts a paragraph. */
function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i]!;
  if (fenceOf(l) || headingOf(l) || isHr(l) || isQuote(l)) return true;
  const m = markerOf(l);
  if (m && !m.empty && (!m.ordered || m.start === 1)) return true;
  return tableAt(lines, i) !== null;
}

function parseBlocks(lines: string[], depth: number, listDepth: number, cx: BCtx): Block[] {
  if (depth > LIMITS.depth) throw ABORT;
  const out: Block[] = [];
  let i = 0;
  const n = lines.length;
  while (i < n) {
    const l = lines[i]!;
    if (blank(l)) {
      i++;
      continue;
    }
    const f = fenceOf(l);
    if (f) {
      const ind = indentOf(l);
      const body: string[] = [];
      let j = i + 1;
      for (; j < n; j++) {
        const x = lines[j]!;
        const cl = fenceOf(x);
        if (cl && cl.ch === f.ch && cl.n >= f.n && !cl.info) break;
        body.push(indentOf(x) >= ind ? x.slice(ind) : x.trimStart());
      }
      bump(cx);
      out.push({ t: 'code', lang: f.info.slice(0, 60).split(/\s/, 1)[0]!.replace(/[^\w+#.-]/g, '').slice(0, 20), s: body.join('\n') });
      i = j + 1;
      continue;
    }
    const hd = headingOf(l);
    if (hd) {
      const c = parseInline(hd.text, cx);
      bump(cx);
      out.push({ t: 'h', level: hd.level <= 2 ? 2 : hd.level === 3 ? 3 : 4, slug: slugOf(plainOf(c), cx), c });
      i++;
      continue;
    }
    if (isHr(l)) {
      bump(cx);
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (isQuote(l)) {
      const inner: string[] = [];
      while (i < n && isQuote(lines[i]!)) {
        const x = lines[i]!;
        const k = indentOf(x) + 1;
        inner.push(x[k] === ' ' ? x.slice(k + 1) : x.slice(k));
        i++;
      }
      bump(cx);
      out.push({ t: 'quote', c: parseBlocks(inner, depth + 1, listDepth, cx) });
      continue;
    }
    const m = listDepth < LIMITS.listDepth ? markerOf(l) : null;
    if (m) {
      const ordered = m.ordered;
      const items: ListItem[] = [];
      const first = m.start;
      while (i < n) {
        const mk = markerOf(lines[i]!);
        if (!mk || mk.ordered !== ordered || isHr(lines[i]!)) break;
        const body: string[] = [lines[i]!.slice(mk.content)];
        let j = i + 1;
        let lastBlank = mk.empty;
        while (j < n) {
          const x = lines[j]!;
          if (blank(x)) {
            let k = j + 1;
            while (k < n && blank(lines[k]!)) k++;
            if (k < n && indentOf(lines[k]!) >= mk.width) {
              for (; j < k; j++) body.push('');
              lastBlank = true;
              continue;
            }
            break;
          }
          if (indentOf(x) >= mk.width) {
            body.push(x.slice(mk.width));
            lastBlank = false;
            j++;
          } else if (!lastBlank && !startsBlock(lines, j) && !markerOf(x)) {
            body.push(x.trimStart()); // lazy continuation of the item's paragraph
            j++;
          } else break;
        }
        let task: boolean | undefined;
        const b0 = body[0]!;
        if (/^\[[ xX]\](?: |$)/.test(b0)) {
          task = b0[1] !== ' ';
          body[0] = b0.slice(4);
        }
        bump(cx);
        items.push({ ...(task === undefined ? {} : { task }), c: parseBlocks(body, depth + 1, listDepth + 1, cx) });
        i = j;
        // the next item may follow after blank lines
        let k = i;
        while (k < n && blank(lines[k]!)) k++;
        if (k < n) {
          const nm = markerOf(lines[k]!);
          if (nm && nm.ordered === ordered && !isHr(lines[k]!)) i = k;
        }
      }
      bump(cx);
      out.push({ t: 'list', ordered, start: first, items });
      continue;
    }
    const tb = tableAt(lines, i);
    if (tb) {
      const cols = tb.head.length;
      const rows: Inline[][][] = [];
      let j = i + 2;
      bump(cx, cols);
      while (j < n && !blank(lines[j]!) && lines[j]!.includes('|')) {
        if (rows.length >= MAX_TABLE_ROWS) throw ABORT;
        bump(cx, cols + 1);
        const cells = splitRow(lines[j]!) ?? [];
        const row: Inline[][] = [];
        for (let c = 0; c < cols; c++) row.push(parseInline(cells[c] ?? '', cx));
        rows.push(row);
        j++;
      }
      bump(cx);
      out.push({ t: 'table', align: tb.align, head: tb.head.map((c) => parseInline(c, cx)), rows });
      i = j;
      continue;
    }
    // paragraph
    const para: string[] = [l.trim()];
    let j = i + 1;
    while (j < n && !blank(lines[j]!) && !startsBlock(lines, j)) {
      para.push(lines[j]!.trim());
      j++;
    }
    bump(cx);
    out.push({ t: 'p', c: parseInline(para.join('\n'), cx) });
    i = j;
  }
  return out;
}

/** The AST of `md`, or null when a cap was hit (the caller shows the raw text). Never throws. */
export function parseMarkdown(md: string): Block[] | null {
  if (md.length > LIMITS.chars) return null;
  const lines = md.replace(/\r\n?/g, '\n').split('\n').map((l) => (l.charCodeAt(0) === 9 ? l.replace(/^\t+/, (t) => '    '.repeat(t.length)) : l));
  try {
    return parseBlocks(lines, 0, 0, { n: 0, slugs: new Map() });
  } catch (e) {
    if (e instanceof Abort) return null;
    return null;
  }
}

/** Text length of a block (for the bubble preview budget). */
export function blockChars(b: Block): number {
  switch (b.t) {
    case 'h':
    case 'p':
      return plainOf(b.c).length;
    case 'code':
      return b.s.length;
    case 'quote':
      return b.c.reduce((n, x) => n + blockChars(x), 0);
    case 'list':
      return b.items.reduce((n, it) => n + it.c.reduce((m, x) => m + blockChars(x), 0), 0);
    case 'table':
      return b.head.length + b.rows.reduce((n, r) => n + r.length + r.reduce((m, c) => m + plainOf(c).length, 0), 0) + b.head.reduce((n, c) => n + plainOf(c).length, 0);
    default:
      return 1;
  }
}
