import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { closeDrawer, closeDrawerTo, drawerOpen, restoreFocus } from '../../app/drawer';
import { chooseTheme, theme, themeKind } from '../../app/prefs';
import { path } from '../../app/router';
import { engine } from '../../app/state';
import { t } from '../../i18n';
import { useOwnProfile } from '../../app/profile';
import { ProfileHero } from '../profilebg/ProfileHero';
import { pb } from '../profilebg/strings';
import { PhotoControl } from '../profile/PhotoControl';
import { IconArchive, IconInfo, IconMoon, IconPlus, IconSettings } from '../../ui/Icons';
import type { Phase } from '../../ui/motion';
import { overlays, trapFocus } from '../../ui/overlays';
import { archivedChats, archivedUnread } from './archive';
import { ar } from './archiveStrings';
import { UpdateRow, VersionLabel } from './UpdateRow';
import './drawer.css';

const prefersDark = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
/** The theme actually on screen: an explicit choice, else the system's. */
export const isDark = (): boolean => themeKind(theme.value) === 'dark' || (theme.value === 'system' && prefersDark());

/**
 * Telegram-style side menu. A dialog over the chat list (inside the sidebar column; the whole screen on phones) with a scrim.
 * Focus moves in and returns to the hamburger (`trigger`) on close; Escape, scrim, Back and picking an item close it (history: app/drawer.ts).
 * ChatList keeps it mounted through the exit animation (ui/motion.ts usePresence): `phase` drives the CSS, `onAnimationEnd` (on the panel) ends it.
 * While it slides out it is inert and hidden from assistive tech, the page scroll lock and the focus are already released.
 */
export function Drawer({ trigger, phase = 'open', onAnimationEnd }: { trigger: RefObject<HTMLElement | null>; phase?: Phase; onAnimationEnd?: (e: Event) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [name, setName] = useState<string | null>(null);
  const dark = isDark();
  const ownBg = useOwnProfile()?.bg; // own profile background, shown locally even when not shared
  const archiveCount = archivedChats.value.length;
  const archiveUnread = archivedUnread.value;

  useEffect(() => {
    let live = true;
    void engine.getProfile().then((p) => live && setName(p?.name ?? null), () => undefined);
    return () => {
      live = false;
    };
  }, []);

  // scroll lock + focus: taken while open (also when re-opened during the exit), released the moment the exit starts and on unmount
  const held = useRef(false);
  const prevOverflow = useRef('');
  const release = (): void => {
    if (!held.current) return;
    held.current = false;
    document.body.style.overflow = prevOverflow.current;
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  };
  const exiting = phase === 'exit';
  useLayoutEffect(() => {
    if (exiting) release();
    else if (!held.current) {
      held.current = true;
      root.current?.focus({ preventScroll: true });
      prevOverflow.current = document.body.style.overflow;
      document.body.style.overflow = 'hidden'; // nothing scrolls behind the menu
    }
  }, [exiting]);
  useLayoutEffect(() => release, []);

  // Escape closes the menu wherever the focus is (the scrim covers the main pane on wide screens, so focus can sit outside the dialog)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || overlays.peek().length || !drawerOpen.peek()) return;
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
      data-phase={phase}
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-hidden={exiting ? true : undefined}
      inert={exiting}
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
      <div class="drawer-scrim rm-fade" data-phase={phase} onClick={() => closeDrawer()} />
      <nav class="drawer-panel rm-fade" data-phase={phase} aria-label={t('menu.title')} onAnimationEnd={onAnimationEnd}>
        <ProfileHero bg={ownBg} variant="drawer">
        <div class="drawer-profile">
          <PhotoControl size={64} />
          <button type="button" class="drawer-editbg" aria-label={pb('editBg')} title={pb('editBg')} data-testid="drawer-editbg" onClick={() => closeDrawerTo('/settings/profile-background')}>
            <svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 20h4L19.5 8.5a2.1 2.1 0 000-3l-1-1a2.1 2.1 0 00-3 0L4 16z" />
              <path d="M13.5 6.5l4 4" />
            </svg>
          </button>
          <div class="drawer-name">
            <bdi>{title}</bdi>
          </div>
        </div>
        </ProfileHero>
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
          <li>
            <button type="button" class="drawer-item" onClick={() => closeDrawerTo('/main')}>
              <IconInfo />
              <span>{t('lp.menu')}</span>
            </button>
          </li>
        </ul>
        <VersionLabel />
      </nav>
    </div>
  );
}
