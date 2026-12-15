import './cards.css';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { IconClose } from '../../../ui/Icons';
import { cs } from './strings';

export interface Row {
  /** stable key inside the editor */
  k: number;
  /** id of an existing checklist item (edit mode); absent = new */
  id?: string;
  v: string;
}
let nextKey = 1;
export const mkRow = (v = '', id?: string): Row => ({ k: nextKey++, v, ...(id ? { id } : {}) });

/**
 * The editable list of one-line rows shared by the checklist and poll editors: Enter adds a row below (and focuses it), Enter on an empty last row
 * calls `onDone` (focus Save), Backspace on an empty row removes it and puts the caret at the end of the previous one, a multi-line paste becomes
 * one row per line. Every row is a plain `<input>` with `enterkeyhint="next"`.
 */
export function RowList({
  rows,
  setRows,
  max,
  min = 1,
  maxLen,
  label,
  onDone,
  focusKey,
}: {
  rows: Row[];
  setRows: (r: Row[]) => void;
  max: number;
  min?: number;
  maxLen: number;
  /** aria-label of row i (0-based) */
  label: (i: number) => string;
  onDone: () => void;
  /** row key to focus on first render */
  focusKey?: number;
}) {
  const refs = useRef(new Map<number, HTMLInputElement>());
  const want = useRef<{ k: number; end: boolean } | null>(focusKey ? { k: focusKey, end: true } : null);
  const [, bump] = useState(0);
  // layout effect: the focus moves in the same frame as the new row appears, so a fast typist's next key lands in the new row
  useLayoutEffect(() => {
    const w = want.current;
    if (!w) return;
    want.current = null;
    const el = refs.current.get(w.k);
    if (!el) return;
    el.focus();
    if (w.end) el.setSelectionRange(el.value.length, el.value.length);
  });
  const put = (r: Row[]) => {
    setRows(r);
    bump((x) => x + 1);
  };
  const upd = (k: number, v: string) => put(rows.map((r) => (r.k === k ? { ...r, v } : r)));
  const key = (e: KeyboardEvent, i: number) => {
    const r = rows[i]!;
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      if (i === rows.length - 1 && !r.v.trim()) return onDone();
      if (rows.length >= max) return onDone();
      const n = mkRow();
      want.current = { k: n.k, end: true };
      put([...rows.slice(0, i + 1), n, ...rows.slice(i + 1)]);
    } else if (e.key === 'Backspace' && !r.v && rows.length > min && i > 0) {
      e.preventDefault();
      want.current = { k: rows[i - 1]!.k, end: true };
      put(rows.filter((x) => x.k !== r.k));
    } else if (e.key === 'ArrowDown' && i < rows.length - 1) {
      e.preventDefault();
      refs.current.get(rows[i + 1]!.k)?.focus();
    } else if (e.key === 'ArrowUp' && i > 0) {
      e.preventDefault();
      refs.current.get(rows[i - 1]!.k)?.focus();
    }
  };
  const paste = (e: ClipboardEvent, i: number) => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLInputElement;
    const lines = text.split(/\r\n?|\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return;
    const s = el.selectionStart ?? el.value.length;
    const en = el.selectionEnd ?? s;
    const before = el.value.slice(0, s);
    const after = el.value.slice(en);
    const cur = rows[i]!;
    const made: Row[] = [{ ...cur, v: (before + lines[0]!).slice(0, maxLen) }];
    for (const l of lines.slice(1)) made.push(mkRow(l.slice(0, maxLen)));
    const last = made[made.length - 1]!;
    if (after) made[made.length - 1] = { ...last, v: (last.v + after).slice(0, maxLen) };
    const next = [...rows.slice(0, i), ...made, ...rows.slice(i + 1)].slice(0, max);
    want.current = { k: next[Math.min(i + made.length - 1, next.length - 1)]!.k, end: true };
    put(next);
  };
  return (
    <ul class="cd-rows" role="list">
      {rows.map((r, i) => (
        <li key={r.k} class="cd-row">
          <span class="cd-bullet" aria-hidden="true" />
          <input
            ref={(el) => {
              if (el) refs.current.set(r.k, el);
              else refs.current.delete(r.k);
            }}
            type="text"
            class="cd-in"
            value={r.v}
            maxLength={maxLen}
            enterkeyhint="next"
            autocomplete="off"
            aria-label={label(i)}
            placeholder={label(i)}
            onInput={(e) => upd(r.k, (e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => key(e, i)}
            onPaste={(e) => paste(e, i)}
          />
          {rows.length > min && (
            <button
              type="button"
              class="cd-x"
              tabIndex={-1}
              aria-label={cs('rowRemove')}
              onClick={() => {
                const j = Math.max(0, i - 1);
                const rest = rows.filter((x) => x.k !== r.k);
                if (rest[j]) want.current = { k: rest[j]!.k, end: true };
                put(rest);
              }}
            >
              <IconClose />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
