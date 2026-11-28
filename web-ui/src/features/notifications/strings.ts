import { lang } from '../../i18n';

/** Strings kept with the feature (shared dictionaries untouched). Short labels only. */
const S = {
  en: { title: 'Notifications', blocked: 'Blocked in browser settings', unavailable: 'Not available on this device', ios: 'Tap {icon} then “Add to Home Screen”', error: 'Something went wrong', install: 'Install app', update: 'Update available', updateBtn: 'Update' },
  ru: { title: 'Уведомления', blocked: 'Заблокированы в настройках браузера', unavailable: 'Недоступно на этом устройстве', ios: 'Нажмите {icon}, затем «На экран Домой»', error: 'Что-то пошло не так', install: 'Установить приложение', update: 'Доступно обновление', updateBtn: 'Обновить' },
  uk: { title: 'Сповіщення', blocked: 'Заблоковано в налаштуваннях браузера', unavailable: 'Недоступно на цьому пристрої', ios: 'Натисніть {icon}, потім «На екран Додому»', error: 'Щось пішло не так', install: 'Встановити застосунок', update: 'Доступне оновлення', updateBtn: 'Оновити' },
} as const;

export type Key = keyof (typeof S)['en'];
export const nt = (k: Key): string => S[lang.value][k] ?? S.en[k];
