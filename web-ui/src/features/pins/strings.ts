import { lang } from '../../i18n';

/** Strings of the pinned-messages feature (bar, service line, menu), kept with the feature (shared dictionaries untouched). */
const en = {
  title: 'Pinned message',
  titleN: 'Pinned message #{n}',
  list: 'Pinned messages',
  pin: 'Pin',
  unpin: 'Unpin',
  noteBy: '{name} pinned a message',
  noteMe: 'You pinned a message',
  noteByText: '{name} pinned "{text}"',
  noteMeText: 'You pinned "{text}"',
  noteByPhoto: '{name} pinned a photo',
  noteMePhoto: 'You pinned a photo',
  noteByFile: '{name} pinned a file',
  noteMeFile: 'You pinned a file',
  noteByVoice: '{name} pinned a voice message',
  noteMeVoice: 'You pinned a voice message',
  noteUnknown: 'Someone',
  failed: 'Not sent, tap to retry',
  limit: 'Unpin a message first',
  err: 'Could not change the pinned message. Please try again.',
  gone: 'Original message not found',
};
type Dict = Record<keyof typeof en, string>;
const ru: Dict = {
  title: 'Закреплённое сообщение',
  titleN: 'Закреплённое сообщение #{n}',
  list: 'Закреплённые сообщения',
  pin: 'Закрепить',
  unpin: 'Открепить',
  noteBy: '{name} закрепил(а) сообщение',
  noteMe: 'Вы закрепили сообщение',
  noteByText: '{name} закрепил(а) «{text}»',
  noteMeText: 'Вы закрепили «{text}»',
  noteByPhoto: '{name} закрепил(а) фото',
  noteMePhoto: 'Вы закрепили фото',
  noteByFile: '{name} закрепил(а) файл',
  noteMeFile: 'Вы закрепили файл',
  noteByVoice: '{name} закрепил(а) голосовое сообщение',
  noteMeVoice: 'Вы закрепили голосовое сообщение',
  noteUnknown: 'Кто-то',
  failed: 'Не отправлено, нажмите, чтобы повторить',
  limit: 'Сначала открепите одно из сообщений',
  err: 'Не удалось изменить закреплённое сообщение. Попробуйте ещё раз.',
  gone: 'Исходное сообщение не найдено',
};
const uk: Dict = {
  title: 'Закріплене повідомлення',
  titleN: 'Закріплене повідомлення #{n}',
  list: 'Закріплені повідомлення',
  pin: 'Закріпити',
  unpin: 'Відкріпити',
  noteBy: '{name} закріпив(ла) повідомлення',
  noteMe: 'Ви закріпили повідомлення',
  noteByText: '{name} закріпив(ла) «{text}»',
  noteMeText: 'Ви закріпили «{text}»',
  noteByPhoto: '{name} закріпив(ла) фото',
  noteMePhoto: 'Ви закріпили фото',
  noteByFile: '{name} закріпив(ла) файл',
  noteMeFile: 'Ви закріпили файл',
  noteByVoice: '{name} закріпив(ла) голосове повідомлення',
  noteMeVoice: 'Ви закріпили голосове повідомлення',
  noteUnknown: 'Хтось',
  failed: 'Не надіслано, торкніться, щоб повторити',
  limit: 'Спершу відкріпіть одне з повідомлень',
  err: 'Не вдалося змінити закріплене повідомлення. Спробуйте ще раз.',
  gone: 'Вихідне повідомлення не знайдено',
};
export const pinStrings = { en, ru, uk } as const;

export type PinKey = keyof typeof en;
export const ps = (k: PinKey, vars?: Record<string, string | number>): string => {
  const s = pinStrings[lang.value]?.[k] ?? en[k];
  return vars ? s.replace(/\{(\w+)\}/g, (_, v: string) => String(vars[v] ?? '')) : s;
};
