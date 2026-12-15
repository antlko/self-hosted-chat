import { wakeSearch } from './wake';
import { chats } from '../../app/state';
import { lang } from '../../i18n';
import { clearSearch, scheduleSearch } from './global';
import { IconSearch, IconX } from './icons';
import { query } from './state';
import { ts } from './strings';

/** Search field under the chat-list header (listHeaderExtras). Typing replaces the chat rows with results. */
export function GlobalSearchField() {
  void lang.value;
  if (chats.value.length === 0) return null; // nothing to search yet: no dead control
  const q = query.value;
  return (
    <div class="sr-field" role="search">
      <IconSearch class="icon sr-ico" />
      <input
        type="search"
        class="sr-input"
        placeholder={ts('placeholder')}
        aria-label={ts('placeholder')}
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        enterkeyhint="search"
        value={q}
        onFocus={wakeSearch}
        onInput={(e) => {
          query.value = e.currentTarget.value;
          scheduleSearch(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            clearSearch();
          }
        }}
      />
      {q && (
        <button type="button" class="sr-clear" aria-label={ts('clear')} onClick={clearSearch}>
          <IconX />
        </button>
      )}
    </div>
  );
}
