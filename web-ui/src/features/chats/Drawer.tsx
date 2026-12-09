import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { closeDrawer, closeDrawerTo, drawerOpen, restoreFocus, settingsTarget } from '../../app/drawer';
import { chooseTheme, theme } from '../../app/prefs';
import { path } from '../../app/router';
import { engine } from '../../app/state';
import { t } from '../../i18n';
import { PhotoControl } from '../profile/PhotoControl';
import { IconArchive, IconMoon, IconPlus, IconSettings } from '../../ui/Icons';
import { overlays, trapFocus } from '../../ui/overlays';
import { archivedChats, archivedUnread } from './archive';
import { ar } from './archiveStrings';
import { UpdateRow, VersionLabel } from './UpdateRow';

const prefersDark = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
/** The theme actually on screen: an explicit choice, else the system's. */
export const isDark = (): boolean => theme.value === 'dark' || (theme.value === 'system' && prefersDark());

/**
 * Telegram-style side menu. A dialog over the chat list (inside the sidebar column; the whole screen on phones) with a scrim.
 * Focus moves in and returns to the hamburger (`trigger`) on close; Escape, scrim, Back and picking an item close it (history: app/drawer.ts).
 */
export function Drawer({ trigger }: { trigger: RefObject<HTMLElement | null> }) {
  const root = useRef<HTMLDivElement>(null);
  const [name, setName] = useState<string | null>(null);
  const dark = isDark();
  const archiveCount = archivedChats.value.length;
  const archiveUnread = archivedUnread.value;

  useEffect(() => {
    let live = true;
    void engine.getProfile().then((p) => live && setName(p?.name ?? null), () => undefined);
    return () => {
      live = false;
    };
  }, []);

  useLayoutEffect(() => {
    const el = root.current;
    el?.focus({ preventScroll: true });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // nothing scrolls behind the menu
    return () => {
      document.body.style.overflow = prevOverflow;
      if (restoreFocus) trigger.current?.focus({ preventScroll: true });
    };
  }, []);

  // Escape closes the menu wherever the focus is (the scrim covers the main pane on wide screens, so focus can sit outside the dialog)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || overlays.peek().length) return;
      // another dialog or menu (not ours) owns this key press
      const other = e.target instanceof Element ? e.target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]') : null;
      if (other && other !== root.current) return;
      e.preventDefault();
      closeDrawer();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  // any navigation that did not come from the menu (e.g. a notification click) closes it without touching history
  const here = path.value;
  const first = useRef(here);
  useEffect(() => {
    if (here !== first.current && drawerOpen.peek()) drawerOpen.value = false;
  }, [here]);

  const title = name ?? t('common.you');
  return (
    <div
      class="drawer"
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={t('menu.title')}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeDrawer();
        } else if (root.current) trapFocus(root.current, e);
      }}
    >
      <div class="drawer-scrim" onClick={() => closeDrawer()} />
      <nav class="drawer-panel" aria-label={t('menu.title')}>
        <div class="drawer-profile">
          <PhotoControl size={64} />
          <button
            type="button"
            class="drawer-name"
            onClick={() => {
              settingsTarget.value = 'name';
              closeDrawerTo('/settings');
            }}
          >
            <bdi>{title}</bdi>
          </button>
        </div>
        <ul class="drawer-items">
          <li>
            <button type="button" class="drawer-item" onClick={() => closeDrawerTo('/new')}>
              <IconPlus />
              <span>{t('chats.new')}</span>
            </button>
          </li>
          {archiveCount > 0 && (
            <li>
              <button type="button" class="drawer-item" onClick={() => closeDrawerTo('/archive')}>
                <IconArchive />
                <span>{ar('menu')}</span>
                {archiveUnread > 0 && (
                  <span class="badge" aria-label={`${archiveUnread} ${ar('unreadIn')}`}>
                    {archiveUnread > 99 ? '99+' : archiveUnread}
                  </span>
                )}
                <span class="drawer-count">{archiveCount}</span>
              </button>
            </li>
          )}
          <li>
            <button type="button" class="drawer-item" onClick={() => closeDrawerTo('/settings')}>
              <IconSettings />
              <span>{t('settings.title')}</span>
            </button>
          </li>
          <li>
            <button type="button" class="drawer-item" role="switch" aria-checked={dark} onClick={() => chooseTheme(dark ? 'light' : 'dark')}>
              <IconMoon />
              <span>{t('menu.night')}</span>
              <span class="switch" aria-hidden="true" />
            </button>
          </li>
          <UpdateRow />
        </ul>
        <VersionLabel />
      </nav>
    </div>
  );
}
