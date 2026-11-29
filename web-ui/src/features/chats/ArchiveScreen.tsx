import { useRef } from 'preact/hooks';
import { chats } from '../../app/state';
import { lang } from '../../i18n';
import { Screen } from '../../ui/Screen';
import { archivedChats } from './archive';
import { ar } from './archiveStrings';
import { ChatRow, onRowClick } from './ChatRow';

/** `/archive`: archived active chats and every closed chat (left / removed), newest first. Rows look and act like the main list. */
export function ArchiveScreen() {
  void chats.value;
  const list = archivedChats.value;
  const locale = lang.value;
  const ul = useRef<HTMLUListElement>(null);
  return (
    <Screen title={ar('title')} back="/">
      {list.length === 0 ? (
        <p class="muted center pad" role="status">
          {ar('empty')}
        </p>
      ) : (
        <ul class="rows" ref={ul} onClick={onRowClick} aria-label={ar('title')}>
          {list.map((c) => (
            <li key={c.chatId} data-id={c.chatId}>
              <ChatRow chat={c} selected={false} locale={locale} />
            </li>
          ))}
        </ul>
      )}
    </Screen>
  );
}
