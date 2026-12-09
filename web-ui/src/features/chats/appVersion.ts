import { lang } from '../../i18n';

/** "App version" line of the chat info screen (ADR-011). Kept with the feature. */
const S = {
  en: { label: 'App version', unknown: 'App version: unknown (older app)' },
  ru: { label: 'Версия приложения', unknown: 'Версия приложения: неизвестна (старое приложение)' },
  uk: { label: 'Версія застосунку', unknown: 'Версія застосунку: невідома (старий застосунок)' },
} as const;

/** Text of the line for a contact's announced version (a text node only; the engine already validated the characters). */
export function appVersionText(app: { tag: string; build?: string } | undefined): string {
  const s = S[lang.value] ?? S.en;
  if (!app) return s.unknown;
  return `${s.label}: ${app.tag}${app.build && app.build !== app.tag ? ` (${app.build})` : ''}`; // an untagged dev build is just "dev"
}
