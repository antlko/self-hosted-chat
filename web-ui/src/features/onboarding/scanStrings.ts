import { lang } from '../../i18n';

/** Strings kept with the feature (shared dictionaries untouched). Short labels only. */
const S = {
  en: { btn: 'Scan QR code', title: 'Scan the QR code', hint: 'Point the camera at the QR code', starting: 'Starting the camera…', denied: 'The camera is blocked. Allow it for this site in your browser settings, or paste the link instead.', nocam: 'No camera found. Paste the link instead.', unavailable: 'The camera is not available here. Paste the link instead.', error: 'Could not start the camera. Paste the link instead.', notlink: 'This QR code is not an invite', close: 'Close' },
  ru: { btn: 'Сканировать QR-код', title: 'Сканирование QR-кода', hint: 'Наведите камеру на QR-код', starting: 'Включаем камеру…', denied: 'Камера заблокирована. Разрешите её для этого сайта в настройках браузера или вставьте ссылку.', nocam: 'Камера не найдена. Вставьте ссылку.', unavailable: 'Камера здесь недоступна. Вставьте ссылку.', error: 'Не удалось включить камеру. Вставьте ссылку.', notlink: 'Этот QR-код — не приглашение', close: 'Закрыть' },
  uk: { btn: 'Сканувати QR-код', title: 'Сканування QR-коду', hint: 'Наведіть камеру на QR-код', starting: 'Вмикаємо камеру…', denied: 'Камеру заблоковано. Дозвольте її для цього сайту в налаштуваннях браузера або вставте посилання.', nocam: 'Камеру не знайдено. Вставте посилання.', unavailable: 'Камера тут недоступна. Вставте посилання.', error: 'Не вдалося ввімкнути камеру. Вставте посилання.', notlink: 'Цей QR-код — не запрошення', close: 'Закрити' },
} as const;

export type ScanKey = keyof (typeof S)['en'];
export const sc = (k: ScanKey): string => S[lang.value][k] ?? S.en[k];
