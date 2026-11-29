import { currentLang, t } from '../i18n';

const cache = new Map<string, Intl.DateTimeFormat>();
/** ru/uk use their own (24 h) conventions; English follows the browser's English variant (en-US 12 h, en-GB 24 h), else en-GB. */
export function localeTag(lang: string, nav = typeof navigator === 'undefined' ? '' : navigator.language): string {
  if (lang !== 'en') return lang;
  return /^en(-|$)/i.test(nav) ? nav : 'en-GB';
}

function fmt(key: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const tag = localeTag(currentLang());
  const k = `${tag}|${key}`;
  let f = cache.get(k);
  if (!f) cache.set(k, (f = new Intl.DateTimeFormat(tag, opts)));
  return f;
}

export const timeOf = (ts: number): string => fmt('t', { hour: '2-digit', minute: '2-digit' }).format(ts);

export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const startOfDay = (ts: number): number => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** Chat-list time: today = clock, within a week = weekday, else short date. */
export function listTime(ts: number, now = Date.now()): string {
  if (!ts) return '';
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86400000);
  if (days <= 0) return timeOf(ts);
  if (days < 7) return fmt('w', { weekday: 'short' }).format(ts);
  return fmt('d', { day: 'numeric', month: 'short', year: '2-digit' }).format(ts);
}

/** Date separator label: Today / Yesterday / "12 March" (+ year when not the current one). */
export function dayLabel(ts: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / 86400000);
  if (days === 0) return t('time.today');
  if (days === 1) return t('time.yesterday');
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  return sameYear ? fmt('dm', { day: 'numeric', month: 'long' }).format(ts) : fmt('dmy', { day: 'numeric', month: 'long', year: 'numeric' }).format(ts);
}

/** "12 March 2026": a calendar date in the app language (invite expiry). */
export const dateOf = (ts: number): string => fmt('dmy', { day: 'numeric', month: 'long', year: 'numeric' }).format(ts);
