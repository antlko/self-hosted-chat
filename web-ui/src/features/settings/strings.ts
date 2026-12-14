import { lang } from '../../i18n';

/** Strings of the redesigned Settings page (ADR-014 section 3), kept with the feature so the shared dictionaries stay untouched. */
const S = {
  en: { appearance: 'Appearance', chats: 'Chats', privacy: 'Privacy and security', admin: 'Server admin', version: 'Version', copyHint: 'Tap to copy' },
  ru: { appearance: 'Оформление', chats: 'Чаты', privacy: 'Приватность и безопасность', admin: 'Администратор сервера', version: 'Версия', copyHint: 'Нажмите, чтобы скопировать' },
  uk: { appearance: 'Вигляд', chats: 'Чати', privacy: 'Приватність і безпека', admin: 'Адміністратор сервера', version: 'Версія', copyHint: 'Натисніть, щоб скопіювати' },
} as const;

export type SettingsKey = keyof (typeof S)['en'];
export const ss = (k: SettingsKey): string => (S[lang.value] ?? S.en)[k] ?? S.en[k];
