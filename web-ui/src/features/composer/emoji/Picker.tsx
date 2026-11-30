import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { lang } from '../../../i18n';
import { GROUPS, type GroupId, type Item, addKeywords, loadRecent, pushRecent, search } from './data';
import { es } from './strings';
import './emoji.css';

export interface PickerProps {
  /** Insert at the caret. The picker stays open (several emoji in a row). */
  onPick: (emoji: string) => void;
  /** Escape / outside tap. `refocus`: focus was inside the picker, so the caller should put it back into the message field. */
  onClose: (refocus: boolean) => void;
  /** The toggle button: a tap on it is not an "outside" tap. */
  toggle: HTMLElement | null;
  /** The popover was opened with the keyboard: move focus into it. */
  autoFocus: boolean;
}

const TAB_ICONS: Record<GroupId | 'recent', string> = { recent: '🕘', smileys: '😀', people: '👋', animals: '🐻', food: '🍔', activities: '⚽', travel: '🚗', objects: '💡', symbols: '❤️', flags: '🏁' };

/** Emoji of the table for each language the user may type; loaded on the first search (separate small chunks). */
let kwLoaded: Promise<void> | null = null;
function loadKeywords(): Promise<void> {
  kwLoaded ??= Promise.all([import('./ru'), import('./uk')]).then(([ru, uk]) => {
    addKeywords(ru.RU);
    addKeywords(uk.UK);
  });
  return kwLoaded;
}

function Cell({ it, onPick }: { it: Item; onPick: (e: string) => void }) {
  return (
    <button type="button" role="option" aria-selected="false" class="emoji-cell" tabIndex={-1} onClick={() => onPick(it.e)}>
      {it.e}
    </button>
  );
}

export function EmojiPicker({ onPick, onClose, toggle, autoFocus }: PickerProps) {
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [ready, setReady] = useState(0); // bumps when keyword tables arrived
  const [shown, setShown] = useState(2); // sections rendered so far: the first paint is only "recent" + one group
  const recent = useMemo<Item[]>(() => {
    const byE = new Map(GROUPS.flatMap((g) => g.items).map((i) => [i.e, i] as const));
    return loadRecent().flatMap((e) => (byE.has(e) ? [byE.get(e)!] : []));
  }, []);
  void lang.value;

  const sections = useMemo(() => [...(recent.length ? [{ id: 'recent' as const, items: recent }] : []), ...GROUPS], [recent]);
  const results = useMemo(() => (query.trim() ? search(query) : null), [query, ready]);

  // the remaining groups render one by one while the browser is idle: opening stays instant on weak phones
  useEffect(() => {
    if (shown >= sections.length) return;
    const id = setTimeout(() => setShown((n) => n + 1), 60);
    return () => clearTimeout(id);
  }, [shown, sections.length]);

  useEffect(() => {
    if (query.trim()) void loadKeywords().then(() => setReady((n) => n + 1));
  }, [query.trim() !== '']);

  // roving tabindex: exactly one cell is a tab stop
  useEffect(() => {
    const first = scroller.current?.querySelector<HTMLElement>('.emoji-cell');
    if (first && !scroller.current?.querySelector('.emoji-cell[tabindex="0"]')) first.tabIndex = 0;
  });

  useEffect(() => {
    if (autoFocus) (input.current ?? root.current)?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      const n = e.target as Node;
      if (root.current?.contains(n) || toggle?.contains(n)) return;
      onClose(false);
    };
    addEventListener('pointerdown', outside, true);
    return () => removeEventListener('pointerdown', outside, true);
  }, []);

  const cells = (): HTMLElement[] => [...(scroller.current?.querySelectorAll<HTMLElement>('.emoji-cell') ?? [])];
  const focusCell = (el: HTMLElement | undefined): void => {
    if (!el) return;
    for (const c of scroller.current?.querySelectorAll<HTMLElement>('.emoji-cell[tabindex="0"]') ?? []) c.tabIndex = -1;
    el.tabIndex = 0;
    el.focus({ preventScroll: false });
  };

  const vertical = (from: HTMLElement, dir: 1 | -1): void => {
    const r = from.getBoundingClientRect();
    const all = cells();
    let bestTop = Infinity;
    let best: HTMLElement | undefined;
    let bestDx = Infinity;
    for (const c of all) {
      const b = c.getBoundingClientRect();
      const dy = (b.top - r.top) * dir;
      if (dy < 4) continue;
      const dx = Math.abs(b.left - r.left);
      if (dy < bestTop - 2 || (Math.abs(dy - bestTop) <= 2 && dx < bestDx)) {
        bestTop = Math.min(bestTop, dy);
        bestDx = dx;
        best = c;
      }
    }
    if (best) focusCell(best);
    else if (dir === -1) input.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery('');
        input.current?.focus();
      } else onClose(root.current?.contains(document.activeElement) ?? false);
      return;
    }
    const t = e.target as HTMLElement;
    if (t === input.current) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        focusCell(scroller.current?.querySelector<HTMLElement>('.emoji-cell[tabindex="0"]') ?? cells()[0]);
      }
      return;
    }
    if (!t.classList.contains('emoji-cell')) return;
    const all = cells();
    const i = all.indexOf(t);
    if (e.key === 'ArrowRight') focusCell(all[Math.min(all.length - 1, i + 1)]);
    else if (e.key === 'ArrowLeft') focusCell(all[Math.max(0, i - 1)]);
    else if (e.key === 'ArrowDown') vertical(t, 1);
    else if (e.key === 'ArrowUp') vertical(t, -1);
    else if (e.key === 'Home') focusCell(all[0]);
    else if (e.key === 'End') focusCell(all[all.length - 1]);
    else return;
    e.preventDefault();
  };

  const pick = (e: string) => {
    pushRecent(e);
    onPick(e);
  };

  const jump = (id: string) => {
    const idx = sections.findIndex((s) => s.id === id);
    if (idx >= shown) setShown(idx + 1);
    const go = () => scroller.current?.querySelector<HTMLElement>(`[data-sec="${id}"]`)?.scrollIntoView({ block: 'start' });
    requestAnimationFrame(go);
  };

  return (
    <div
      ref={root}
      class="emoji-pop"
      role="dialog"
      aria-label={es('list')}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // the message field keeps focus (and the phone's keyboard stays up); only the search box may take it
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
      }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
      }}
    >
      <div class="emoji-top">
        <input
          ref={input}
          class="emoji-search"
          type="search"
          autocomplete="off"
          enterkeyhint="search"
          placeholder={es('search')}
          aria-label={es('search')}
          value={query}
          onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
        />
        <div class="emoji-tabs">
          {sections.map((s) => (
            <button key={s.id} type="button" class="emoji-tab" aria-label={es(s.id)} title={es(s.id)} tabIndex={-1} onClick={() => jump(s.id)}>
              {TAB_ICONS[s.id]}
            </button>
          ))}
        </div>
      </div>
      <div class="emoji-scroll" ref={scroller} role="listbox" aria-label={results ? es('results') : es('list')}>
        {results ? (
          results.length ? (
            <div class="emoji-grid">
              {results.map((it) => (
                <Cell key={it.e} it={it} onPick={pick} />
              ))}
            </div>
          ) : (
            <p class="emoji-none" role="status">
              {es('none')}
            </p>
          )
        ) : (
          sections.map((s, i) => (
            <section key={s.id} class="emoji-sec" data-sec={s.id} role="group" aria-label={es(s.id)} style={{ '--rows': Math.ceil(s.items.length / 8) }}>
              <h3 class="emoji-h" aria-hidden="true">
                {es(s.id)}
              </h3>
              {i < shown && (
                <div class="emoji-grid">
                  {s.items.map((it) => (
                    <Cell key={it.e} it={it} onPick={pick} />
                  ))}
                </div>
              )}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
