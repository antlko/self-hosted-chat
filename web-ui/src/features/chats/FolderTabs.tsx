import { useLayoutEffect, useRef } from 'preact/hooks';
import { chatTab, folderState } from '../../app/state';
import { lang } from '../../i18n';
import { currentTab, tabIds, tabUnread } from './folders';
import { fs } from './foldersStrings';
import './folderTabs.css';

/** Tabs row over the chat list ("All" + the user's folders). Rendered only when at least one folder exists. ONE indicator slides under the active tab (translateX + scaleX only). */
export function FolderTabs() {
  const names = new Map(folderState.value.folders.map((f) => [f.id, f.name] as const));
  const tabs = tabIds.value.map((id) => ({ id, name: id === 'all' ? fs('tabAll') : (names.get(id) ?? '') }));
  const cur = currentTab.value;
  const unread = tabUnread.value;
  void lang.value;
  const row = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const sig = tabs.map((x) => `${x.id}:${x.name}:${unread.get(x.id) ?? 0}`).join('|');
  useLayoutEffect(() => {
    const r = row.current;
    const b = bar.current;
    if (!r || !b) return;
    const place = (first: boolean) => {
      const el = r.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!el) return;
      const eb = el.getBoundingClientRect(); // fractional, unlike offsetLeft / offsetWidth
      b.style.transform = `translateX(${eb.left - r.getBoundingClientRect().left + r.scrollLeft - r.clientLeft}px) scaleX(${eb.width})`; // the bar is 1 px wide: scaleX = the tab width
      if (first && !b.classList.contains('ready')) requestAnimationFrame(() => b.classList.add('ready')); // the first placement does not glide in from 0
    };
    place(true);
    r.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    // the tabs change width after the first layout (web font swap, a badge leaving, a resize): keep the bar exactly under the active tab
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => place(false));
    r.querySelectorAll('.folder-tab').forEach((t) => ro?.observe(t));
    void document.fonts?.ready.then(() => place(false));
    return () => ro?.disconnect();
  }, [cur, sig]);
  const move = (e: KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = tabs[(i + d + tabs.length) % tabs.length]!;
    chatTab.value = n.id;
    queueMicrotask(() => [...(row.current?.querySelectorAll<HTMLElement>('[data-tab]') ?? [])].find((b) => b.dataset.tab === n.id)?.focus());
  };
  return (
    <div class="folder-tabs" role="tablist" aria-label={fs('tabs')} ref={row}>
      {tabs.map((x, i) => {
        const n = unread.get(x.id) ?? 0;
        const sel = x.id === cur;
        return (
          <button key={x.id} type="button" role="tab" class="folder-tab" data-tab={x.id} aria-selected={sel} tabIndex={sel ? 0 : -1} onClick={() => (chatTab.value = x.id)} onKeyDown={(e) => move(e, i)}>
            <bdi>{x.name}</bdi>
            {n > 0 && !sel && <span class="folder-unread" aria-label={String(n)}>{n > 99 ? '99+' : n}</span>}
          </button>
        );
      })}
      <span class="folder-underline" ref={bar} aria-hidden="true" />
    </div>
  );
}
