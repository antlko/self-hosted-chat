import { lang } from '../../i18n';

/** Strings of the menu's "Check for updates" row and version label, kept with the feature (shared dictionaries untouched). */
const S = {
  en: { check: 'Check for updates', checking: 'Checking…', latest: 'You have the latest version', found: 'Update found', apply: 'Update and reload', offline: 'Could not check (offline)', call: 'Finish the call first', guarded: 'Could not update. Ask the server owner to clear the cache.', version: 'Version {v}', older: 'Your app is older than the server (build {a} vs {b})', tap: 'Tap to update' },
  ru: { check: 'Проверить обновления', checking: 'Проверяем…', latest: 'У вас последняя версия', found: 'Найдено обновление', apply: 'Обновить и перезагрузить', offline: 'Не удалось проверить (нет сети)', call: 'Сначала завершите звонок', guarded: 'Не удалось обновить. Попросите владельца сервера очистить кэш.', version: 'Версия {v}', older: 'Ваше приложение старее сервера (сборка {a} и {b})', tap: 'Нажмите, чтобы обновить' },
  uk: { check: 'Перевірити оновлення', checking: 'Перевіряємо…', latest: 'У вас остання версія', found: 'Знайдено оновлення', apply: 'Оновити й перезавантажити', offline: 'Не вдалося перевірити (немає мережі)', call: 'Спершу завершіть дзвінок', guarded: 'Не вдалося оновити. Попросіть власника сервера очистити кеш.', version: 'Версія {v}', older: 'Ваш застосунок старіший за сервер (збірка {a} і {b})', tap: 'Натисніть, щоб оновити' },
} as const;

export type UpdateKey = keyof (typeof S)['en'];
export const us = (k: UpdateKey): string => S[lang.value]?.[k] ?? S.en[k];
