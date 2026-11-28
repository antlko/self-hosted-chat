import { useLayoutEffect, useRef } from 'preact/hooks';
import { chats, connection } from '../../app/state';
import { navigate, parse, path } from '../../app/router';
import { lang, t } from '../../i18n';
import { createFlip } from '../../ui/flip';
import { listHeaderExtras, listOverride } from '../../ui/extensions';
import { IconPlus, IconSettings } from '../../ui/Icons';
import { ChatRow, onRowClick } from './ChatRow';

const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Chat list, newest activity first. Reordering is animated with FLIP (transform only). */
export function ChatList() {
  const list = chats.value;
  const route = parse(path.value);
  const selectedId = 'chatId' in route ? route.chatId : null;
  const ul = useRef<HTMLUListElement>(null);
  const flip = useRef(createFlip({ reduced: reducedMotion }));
  const order = list.map((c) => c.chatId).join(',');
  const locale = lang.value;
  const offline = connection.value === 'waiting' || (typeof navigator !== 'undefined' && navigator.onLine === false);

  useLayoutEffect(() => {
    const el = ul.current;
    if (!el) return;
    const items = [...el.children].map((li) => ({ id: (li as HTMLElement).dataset.id!, el: li as HTMLElement }));
    flip.current.play(items);
  }, [order]);

  return (
    <div class="chatlist">
      <header class="bar">
        <h1>{t('chats.title')}</h1>
        <button type="button" class="icon-btn" aria-label={t('settings.title')} onClick={() => navigate('/settings')}>
          <IconSettings />
        </button>
      </header>
      {listHeaderExtras.list().map((e) => (
        <e.component key={e.id} />
      ))}
      {offline && (
        <div class="netbar" role="status">
          {t('conn.offline')}
        </div>
      )}
      {listOverride.value ? (
        <div class="list-override">{listOverride.value}</div>
      ) : list.length === 0 ? (
        <div class="empty">
          <button type="button" class="btn primary big" onClick={() => navigate('/new')}>
            <IconPlus />
            {t('chats.new')}
          </button>
        </div>
      ) : (
        <>
          <ul class="rows" ref={ul} onClick={onRowClick}>
            {list.map((c) => (
              <li key={c.chatId} data-id={c.chatId}>
                <ChatRow chat={c} selected={c.chatId === selectedId} locale={locale} />
              </li>
            ))}
          </ul>
          <button type="button" class="btn primary fab" onClick={() => navigate('/new')}>
            <IconPlus />
            {t('chats.new')}
          </button>
        </>
      )}
    </div>
  );
}
