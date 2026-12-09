import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { drawerOpen, initDrawer, openDrawer } from '../../app/drawer';
import { navigate, parse, path } from '../../app/router';
import { lang, t } from '../../i18n';
import { createFlip } from '../../ui/flip';
import { listHeaderExtras, listOverride } from '../../ui/extensions';
import { IconMenu, IconPlus } from '../../ui/Icons';
import { Lazy } from '../../ui/Lazy';
import { mainChats } from './archive';
import { ChatRow, onRowClick } from './ChatRow';
import { ConnBar } from './ConnBar';
import { railMode } from './sidebarWidth';

const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Only the first rows are animated (about two screens): FLIP reads the layout of every row it is given, and reorders happen at the top. */
const FLIP_ROWS = 40;

/** Chat list, newest activity first. Reordering is animated with FLIP (transform only). */
export function ChatList() {
  const list = mainChats.value;
  const route = parse(path.value);
  const selectedId = 'chatId' in route ? route.chatId : null;
  const ul = useRef<HTMLUListElement>(null);
  const flip = useRef(createFlip({ reduced: reducedMotion }));
  const burger = useRef<HTMLButtonElement>(null);
  useEffect(() => initDrawer(), []);
  const order = list.map((c) => c.chatId).join(',');
  const locale = lang.value;
  const rail = railMode.value;
  const newLabel = t('chats.new');
  const tip = rail ? { 'aria-label': newLabel, title: newLabel } : {};

  useLayoutEffect(() => {
    const el = ul.current;
    if (!el) return;
    const items = [...el.children].slice(0, FLIP_ROWS).map((li) => ({ id: (li as HTMLElement).dataset.id!, el: li as HTMLElement }));
    flip.current.play(items);
  }, [order]);

  return (
    <div class="chatlist">
      <header class="bar">
        <button ref={burger} type="button" class="icon-btn" aria-label={t('menu.open')} aria-haspopup="dialog" aria-expanded={drawerOpen.value} onClick={openDrawer}>
          <IconMenu />
        </button>
        <h1>{t('chats.title')}</h1>
      </header>
      {listHeaderExtras.list().map((e) => (
        <e.component key={e.id} />
      ))}
      <ConnBar offline />
      {listOverride.value ? (
        <div class="list-override">{listOverride.value}</div>
      ) : list.length === 0 ? (
        <div class="empty">
          <button type="button" class="btn primary big" {...tip} onClick={() => navigate('/new')}>
            <IconPlus />
            {!rail && newLabel}
          </button>
        </div>
      ) : (
        <>
          <ul class="rows" ref={ul} onClick={onRowClick}>
            {list.map((c) => (
              <li key={c.chatId} data-id={c.chatId}>
                <ChatRow chat={c} selected={c.chatId === selectedId} locale={locale} rail={rail} />
              </li>
            ))}
          </ul>
          <button type="button" class="btn primary fab" {...tip} onClick={() => navigate('/new')}>
            <IconPlus />
            {!rail && newLabel}
          </button>
        </>
      )}
      {drawerOpen.value && <Lazy load={() => import('./Drawer')} pick={(m) => m.Drawer} trigger={burger} />}
    </div>
  );
}
