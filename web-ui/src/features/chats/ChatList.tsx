import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { drawerOpen, initDrawer, openDrawer } from '../../app/drawer';
import { loadDrawer, loadFolders, loadNewChat, loadSettings } from '../../app/loaders';
import { navigate, parse, path } from '../../app/router';
import { lang, t } from '../../i18n';
import { createFlip } from '../../ui/flip';
import { listHeaderExtras, listOverride } from '../../ui/extensions';
import { IconMenu, IconPlus } from '../../ui/Icons';
import { Lazy } from '../../ui/Lazy';
import { intentProps, prefetchIdle, reducedMotion, usePresence } from '../../ui/motion';
import { mainChats } from './archive';
import { FolderTabs } from './FolderTabs';
import { currentTab, movePinned, pinnedIds, reorderPinned, shownPins, showTabs, tabChats, tabIds } from './folders';
import { attachPinDrag, type PinDrag } from './pinDrag';
import { fs } from './foldersStrings';
import { ChatRow, onRowClick } from './ChatRow';
import { ConnBar } from './ConnBar';
import { railMode } from './sidebarWidth';
import { colorPrefs } from '../colors/state';
import { useOwnProfile } from '../../app/profile';
import { ProfileHero } from '../profilebg/ProfileHero';

/** Only the first rows are animated (about two screens): FLIP reads the layout of every row it is given, and reorders happen at the top. */
const FLIP_ROWS = 40;

/** The list of the new tab enters from the side the tab sits on: a short slide + fade (opacity only under reduced motion / low-effects). Transform on the <ul> only for the 200 ms, nothing is left behind. */
function slideTab(el: HTMLElement, dir: number): void {
  if (typeof el.animate !== 'function') return;
  const flat = reducedMotion() || document.documentElement.hasAttribute('data-lowfx') || dir === 0;
  const from = flat ? 'none' : `translateX(${dir * 28}px)`;
  el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], { duration: reducedMotion() ? 120 : 200, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
}

/** Chat list, newest activity first. Reordering is animated with FLIP (transform only). */
export function ChatList() {
  const all = mainChats.value;
  const list = tabChats.value;
  const tab = currentTab.value;
  const pins = pinnedIds.value;
  const tabsOn = showTabs.value;
  const route = parse(path.value);
  const selectedId = 'chatId' in route ? route.chatId : null;
  const ul = useRef<HTMLUListElement>(null);
  const flip = useRef(createFlip({ reduced: reducedMotion }));
  const burger = useRef<HTMLButtonElement>(null);
  const ownBg = useOwnProfile()?.bg; // the own profile background shows here locally, shared or not
  const drag = useRef<PinDrag | null>(null);
  useEffect(() => initDrawer(), []);
  // the side menu, Settings, Folders and New chat are lazy chunks: fetch them when the browser is idle so opening them never waits
  useEffect(() => prefetchIdle(loadDrawer, loadSettings, loadNewChat, loadFolders), []);
  const drawer = usePresence(drawerOpen.value, 200);
  const order = list.map((c) => c.chatId).join(',');
  const shownTab = useRef(tab);
  const locale = lang.value;
  const rail = railMode.value;
  const newLabel = t('chats.new');
  const tip = rail ? { 'aria-label': newLabel, title: newLabel } : {};

  useLayoutEffect(() => {
    const el = ul.current;
    if (shownTab.current !== tab) {
      const ids = tabIds.peek();
      const dir = Math.sign(ids.indexOf(tab) - ids.indexOf(shownTab.current)) * (document.documentElement.dir === 'rtl' ? -1 : 1);
      shownTab.current = tab; // another tab is a new list, not a reorder: no rows fly across
      flip.current = createFlip({ reduced: reducedMotion });
      if (el) {
        slideTab(el, dir);
        if (el.previousElementSibling?.classList.contains('folder-empty')) slideTab(el.previousElementSibling as HTMLElement, dir);
      }
    }
    if (!el) return;
    // a drag that was just dropped: the rows already sit in their new slots (inline transforms); drop those and do not FLIP the reorder again
    if (drag.current?.settle()) flip.current = createFlip({ reduced: reducedMotion });
    const items = [...el.children].slice(0, FLIP_ROWS).map((li) => ({ id: (li as HTMLElement).dataset.id!, el: li as HTMLElement }));
    flip.current.play(items);
  }, [order, tab]);

  const hasRows = !listOverride.value && all.length > 0;
  useEffect(() => {
    const el = ul.current;
    if (!el || !hasRows) return;
    const a = attachPinDrag(el, { pinned: () => shownPins.peek(), commit: (o) => void reorderPinned(o), reduced: reducedMotion });
    drag.current = a;
    return () => {
      a.destroy();
      drag.current = null;
    };
  }, [hasRows]);
  /** Alt+Up / Alt+Down on a pinned row moves it (the keyboard way to reorder). */
  const rowKey = (e: KeyboardEvent) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>('a[data-chat]');
    const id = a?.dataset.chat;
    const at = id ? shownPins.peek().indexOf(id) : -1;
    if (!id || at < 0 || shownPins.peek().length < 2) return;
    e.preventDefault();
    void movePinned(id, at + (e.key === 'ArrowDown' ? 1 : -1)).then(() => requestAnimationFrame(() => ul.current?.querySelector<HTMLElement>(`a[data-chat="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })));
  };

  return (
    <div class="chatlist" data-cc-list={colorPrefs.value.list || undefined}>
      <ProfileHero bg={ownBg} variant="list">
      <header class="bar">
        <button ref={burger} type="button" class="icon-btn" aria-label={t('menu.open')} aria-haspopup="dialog" aria-expanded={drawerOpen.value} onClick={openDrawer} {...intentProps(loadDrawer)}>
          <IconMenu />
        </button>
        <h1>{t('chats.title')}</h1>
      </header>
      {listHeaderExtras.list().map((e) => (
        <e.component key={e.id} />
      ))}
      {tabsOn && <FolderTabs />}
      </ProfileHero>
      <ConnBar offline />
      {listOverride.value ? (
        <div class="list-override">{listOverride.value}</div>
      ) : all.length === 0 ? (
        <div class="empty">
          <button type="button" class="btn primary big" {...tip} onClick={() => navigate('/new')}>
            <IconPlus />
            {!rail && newLabel}
          </button>
        </div>
      ) : (
        <>
          {list.length === 0 && (
            <p class="muted center pad folder-empty" role="status">
              {fs('emptyTab')}
            </p>
          )}
          <ul class="rows" ref={ul} onClick={onRowClick} onKeyDown={rowKey}>
            {list.map((c) => (
              <li key={c.chatId} data-id={c.chatId}>
                <ChatRow chat={c} selected={c.chatId === selectedId} locale={locale} rail={rail} pinned={pins.has(c.chatId)} />
              </li>
            ))}
          </ul>
          <button type="button" class="btn primary fab" {...tip} onClick={() => navigate('/new')}>
            <IconPlus />
            {!rail && newLabel}
          </button>
        </>
      )}
      {drawer.mounted && <Lazy load={loadDrawer} pick={(m) => m.Drawer} trigger={burger} phase={drawer.phase} onAnimationEnd={drawer.onAnimationEnd} />}
    </div>
  );
}
