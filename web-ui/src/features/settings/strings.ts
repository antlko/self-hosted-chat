import { lang } from '../../i18n';

/** Strings of the redesigned Settings page (ADR-014 section 3), kept with the feature so the shared dictionaries stay untouched. */
const S = {
  en: { appearance: 'Appearance', chats: 'Chats', privacy: 'Privacy and security', admin: 'Server admin', version: 'Version', copyHint: 'Tap to copy', fpLabel: 'Fingerprint', fpCopy: 'Copy fingerprint', editName: 'Edit name', moveSub: 'Continue this account on a new phone', outSub: 'Removes your data from this phone only', delSub: 'Removes your account from the server for good', createSub: 'So you can enter this account again' },
  ru: { appearance: 'Оформление', chats: 'Чаты', privacy: 'Приватность и безопасность', admin: 'Администратор сервера', version: 'Версия', copyHint: 'Нажмите, чтобы скопировать', fpLabel: 'Отпечаток', fpCopy: 'Скопировать отпечаток', editName: 'Изменить имя', moveSub: 'Продолжить этот аккаунт на новом телефоне', outSub: 'Удаляет данные только с этого телефона', delSub: 'Удаляет аккаунт с сервера навсегда', createSub: 'Чтобы снова войти в этот аккаунт' },
  uk: { appearance: 'Вигляд', chats: 'Чати', privacy: 'Приватність і безпека', admin: 'Адміністратор сервера', version: 'Версія', copyHint: 'Натисніть, щоб скопіювати', fpLabel: 'Відбиток', fpCopy: 'Скопіювати відбиток', editName: 'Змінити імʼя', moveSub: 'Продовжити цей акаунт на новому телефоні', outSub: 'Видаляє дані лише з цього телефона', delSub: 'Видаляє акаунт із сервера назавжди', createSub: 'Щоб знову увійти в цей акаунт' },
} as const;

export type SettingsKey = keyof (typeof S)['en'];
export const ss = (k: SettingsKey): string => (S[lang.value] ?? S.en)[k] ?? S.en[k];
