import { localeTag } from '../../app/format';
import { currentLang, t } from '../../i18n';
import type { PresenceInfo } from '../../engine';

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(tag: string, tz: string | undefined, key: string, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${tag}|${tz ?? ''}|${key}`;
  let f = cache.get(k);
  if (!f) cache.set(k, (f = new Intl.DateTimeFormat(tag, { ...o, timeZone: tz })));
  return f;
}

/** Calendar day number (days since 1970-01-01) of `ts` in `tz` (default: the user's own). DST-safe: no 24 h arithmetic. */
function dayNumber(ts: number, tz: string | undefined): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(ts);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Math.floor(Date.UTC(n('year'), n('month') - 1, n('day')) / 86400000);
}
const yearOf = (ts: number, tz: string | undefined): number => Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric' }).format(ts));

/**
 * The subtitle for a direct-chat peer: "online", "last seen today at 14:32", "... yesterday at 20:10", "... 12 Dec at 09:05"
 * (year added for other years). Empty when the peer hides it or never connected (no "recently" fallback). `now`, `tag` and `tz` are
 * injectable for tests; by default the app language and the user's own time zone.
 */
export function presenceText(info: PresenceInfo | undefined, now: number, o: { tag?: string; tz?: string } = {}): string {
  if (!info) return '';
  if (info.online) return t('presence.online');
  if (info.lastSeenAt === null) return '';
  const tag = o.tag ?? localeTag(currentLang());
  const time = fmt(tag, o.tz, 't', { hour: '2-digit', minute: '2-digit' }).format(info.lastSeenAt);
  const diff = dayNumber(now, o.tz) - dayNumber(info.lastSeenAt, o.tz);
  if (diff <= 0) return t('presence.seenToday', { time });
  if (diff === 1) return t('presence.seenYesterday', { time });
  const sameYear = yearOf(info.lastSeenAt, o.tz) === yearOf(now, o.tz);
  const date = sameYear ? fmt(tag, o.tz, 'd', { day: 'numeric', month: 'short' }).format(info.lastSeenAt) : fmt(tag, o.tz, 'dy', { day: 'numeric', month: 'short', year: 'numeric' }).format(info.lastSeenAt);
  return t('presence.seenDate', { date, time });
}
