import { lang } from '../../i18n';

/** Strings kept with the feature (shared dictionaries untouched). Short labels only. */
const S = {
  en: { title: 'Notifications', blocked: 'Blocked in browser settings', unavailable: 'Not available on this device', ios: 'Tap {icon} then “Add to Home Screen”', error: 'Something went wrong', install: 'Install app', update: 'Update available', updateBtn: 'Update', askTitle: 'Get notified about new messages', askText: 'We will let you know when someone writes to you, even if the app is closed.', askOn: 'Turn on', askLater: 'Not now' },
  ru: { title: 'Уведомления', blocked: 'Заблокированы в настройках браузера', unavailable: 'Недоступно на этом устройстве', ios: 'Нажмите {icon}, затем «На экран Домой»', error: 'Что-то пошло не так', install: 'Установить приложение', update: 'Доступно обновление', updateBtn: 'Обновить', askTitle: 'Получайте уведомления о новых сообщениях', askText: 'Мы подскажем, когда вам напишут, даже если приложение закрыто.', askOn: 'Включить', askLater: 'Не сейчас' },
  uk: { title: 'Сповіщення', blocked: 'Заблоковано в налаштуваннях браузера', unavailable: 'Недоступно на цьому пристрої', ios: 'Натисніть {icon}, потім «На екран Додому»', error: 'Щось пішло не так', install: 'Встановити застосунок', update: 'Доступне оновлення', updateBtn: 'Оновити', askTitle: 'Отримуйте сповіщення про нові повідомлення', askText: 'Ми підкажемо, коли вам напишуть, навіть якщо застосунок закрито.', askOn: 'Увімкнути', askLater: 'Не зараз' },
} as const;

export type Key = keyof (typeof S)['en'];
export const nt = (k: Key): string => S[lang.value][k] ?? S.en[k];
