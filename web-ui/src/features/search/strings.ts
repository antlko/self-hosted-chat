/** Search UI strings (own dictionary: the shared i18n files are edited by several stages at once). en / ru / uk. */
import { lang } from '../../i18n';

type D = Record<string, string>;
const en: D = {
  placeholder: 'Search',
  clear: 'Clear search',
  none: 'No results',
  noneFor: 'Nothing found for “{q}”',
  indexing: 'Indexing older messages… {pct}%',
  unavailable: 'Search is not available right now',
  starting: 'Opening search…',
  inChat: 'Search in chat',
  inChatPlaceholder: 'Search in this chat',
  prev: 'Previous match',
  next: 'Next match',
  close: 'Close search',
  count: '{pos} of {total}',
  similar: 'Similar words',
  results: 'Search results',
  more: 'Showing the best {n} results',
  empty: 'Type to search',
  you: 'You',
  quota: 'Storage is full: older messages are not searchable yet',
};
const ru: D = {
  placeholder: 'Поиск',
  clear: 'Очистить поиск',
  none: 'Ничего не найдено',
  noneFor: 'По запросу «{q}» ничего нет',
  indexing: 'Индексация старых сообщений… {pct}%',
  unavailable: 'Поиск сейчас недоступен',
  starting: 'Открываем поиск…',
  inChat: 'Поиск в чате',
  inChatPlaceholder: 'Поиск в этом чате',
  prev: 'Предыдущее совпадение',
  next: 'Следующее совпадение',
  close: 'Закрыть поиск',
  count: '{pos} из {total}',
  similar: 'Похожие слова',
  results: 'Результаты поиска',
  more: 'Показаны {n} лучших результатов',
  empty: 'Введите запрос',
  you: 'Вы',
  quota: 'Память заполнена: старые сообщения пока не доступны для поиска',
};
const uk: D = {
  placeholder: 'Пошук',
  clear: 'Очистити пошук',
  none: 'Нічого не знайдено',
  noneFor: 'За запитом «{q}» нічого немає',
  indexing: 'Індексація старих повідомлень… {pct}%',
  unavailable: 'Пошук зараз недоступний',
  starting: 'Відкриваємо пошук…',
  inChat: 'Пошук у чаті',
  inChatPlaceholder: 'Пошук у цьому чаті',
  prev: 'Попередній збіг',
  next: 'Наступний збіг',
  close: 'Закрити пошук',
  count: '{pos} з {total}',
  similar: 'Схожі слова',
  results: 'Результати пошуку',
  more: 'Показано {n} найкращих результатів',
  empty: 'Введіть запит',
  you: 'Ви',
  quota: 'Пам’ять заповнена: старі повідомлення поки недоступні для пошуку',
};
const dicts: Record<string, D> = { en, ru, uk };

/** Reactive like the app's t(): reading `lang.value` subscribes the caller. */
export function ts(key: string, params?: Record<string, string | number>): string {
  const d = dicts[lang.value] ?? en;
  const s = d[key] ?? en[key] ?? key;
  return params ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : s;
}
export const searchStrings = { en, ru, uk };
