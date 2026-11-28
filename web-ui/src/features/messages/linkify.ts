export type Seg = string | { href: string; text: string };

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
function isHttpUrl(href: string): boolean {
  try {
    const u = new URL(href);
    return (u.protocol === 'https:' || u.protocol === 'http:') && (u.hostname.includes('.') || u.hostname === 'localhost');
  } catch {
    return false;
  }
}
const MAX_LINK = 2048;
const count = (s: string, ch: string): number => s.split(ch).length - 1;

/** Splits text into plain strings and http(s) links. Output is rendered as text nodes / <a>, never as HTML. */
export function linkify(text: string): Seg[] {
  const out: Seg[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    let raw = m[0];
    const at = m.index ?? 0;
    if (raw.length > MAX_LINK) continue; // absurdly long: leave as plain text (bounded work per message)
    // one backwards pass; ')' is trimmed only when unbalanced
    const open = count(raw, '(');
    let close = count(raw, ')');
    let end = raw.length;
    while (end > 0) {
      const c = raw[end - 1]!;
      if (/[.,;:!?\]}»”’]/.test(c)) end--;
      else if (c === ')' && open < close) {
        end--;
        close--;
      } else break;
    }
    raw = raw.slice(0, end);
    const href = /^www\./i.test(raw) ? `https://${raw}` : raw;
    if (!isHttpUrl(href)) continue;
    if (at > last) out.push(text.slice(last, at));
    out.push({ href, text: raw });
    last = at + raw.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
