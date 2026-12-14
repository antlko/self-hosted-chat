import type { MessageView } from '../../engine';

/** Longest text shown inside the quotes of the service line (characters, the ellipsis comes on top). */
export const NOTE_MAX = 32;

export type NoteTarget = { k: 'text'; text: string } | { k: 'photo' | 'file' | 'voice' | 'none' };

const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const chars = (s: string): string[] => (seg ? Array.from(seg.segment(s), (x) => x.segment) : Array.from(s));

/** One line, whitespace collapsed, cut after NOTE_MAX user-perceived characters (never inside a surrogate pair / emoji sequence) + '…'. */
export function clip(s: string, max = NOTE_MAX): string {
  const c = s.replace(/\s+/g, ' ').trim();
  const cs = chars(c);
  return cs.length > max ? `${cs.slice(0, max).join('').trimEnd()}…` : c;
}

/** What the service line says about the pinned message: its own text, or only its kind (a file name is never shown). */
export function noteTarget(v: MessageView | null | undefined): NoteTarget {
  if (!v || v.deleted) return { k: 'none' };
  if (v.kind === 'text') {
    const text = clip((v.body as { text?: unknown } | null)?.text && typeof (v.body as { text: unknown }).text === 'string' ? (v.body as { text: string }).text : '');
    return text ? { k: 'text', text } : { k: 'none' };
  }
  return v.kind === 'photo' || v.kind === 'file' || v.kind === 'voice' ? { k: v.kind } : { k: 'none' };
}
