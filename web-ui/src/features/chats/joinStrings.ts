import { lang } from '../../i18n';

/** Strings of the "Join with a link or code" choice, kept with the feature (shared dictionaries untouched). */
const S = {
  en: { choice: 'Join with a link or code', label: 'Paste the link or code you received', go: 'Join', joining: 'Joining…' },
  ru: { choice: 'Войти по ссылке или коду', label: 'Вставьте полученную ссылку или код', go: 'Присоединиться', joining: 'Присоединяемся…' },
  uk: { choice: 'Приєднатися за посиланням або кодом', label: 'Вставте отримане посилання або код', go: 'Приєднатися', joining: 'Приєднуємося…' },
} as const;

export type JoinKey = keyof (typeof S)['en'];
export const jn = (k: JoinKey): string => S[lang.value][k] ?? S.en[k];
