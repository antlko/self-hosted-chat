import { beforeEach, describe, expect, it } from 'vitest';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { presenceText } from './presenceText';

const TZ = 'Europe/Berlin';
// Berlin: UTC+1 in winter, UTC+2 in summer. 2026-03-29 02:00 -> 03:00 is the spring DST jump.
const at = (iso: string) => Date.parse(iso);
const seen = (iso: string) => ({ online: false, lastSeenAt: at(iso) });

describe('presenceText', () => {
  beforeEach(() => setDict(en, 'en'));

  it('online wins; hidden / never connected / unknown give nothing (no "recently" fallback)', () => {
    const now = at('2026-12-12T12:00:00Z');
    expect(presenceText({ online: true, lastSeenAt: null }, now, { tag: 'en-GB', tz: TZ })).toBe('online');
    expect(presenceText({ online: false, lastSeenAt: null }, now, { tag: 'en-GB', tz: TZ })).toBe('');
    expect(presenceText(undefined, now, { tag: 'en-GB', tz: TZ })).toBe('');
  });

  it('today / yesterday / older date, 24 h clock in the user time zone (en-GB)', () => {
    const now = at('2026-12-12T15:00:00Z'); // 16:00 Berlin
    const o = { tag: 'en-GB', tz: TZ };
    expect(presenceText(seen('2026-12-12T13:32:00Z'), now, o)).toBe('last seen today at 14:32');
    expect(presenceText(seen('2026-12-11T19:10:00Z'), now, o)).toBe('last seen yesterday at 20:10');
    expect(presenceText(seen('2026-12-09T08:05:00Z'), now, o)).toBe('last seen 9 Dec at 09:05');
    expect(presenceText(seen('2025-12-12T08:05:00Z'), now, o)).toBe('last seen 12 Dec 2025 at 09:05');
  });

  it('midnight edge: 23:59 vs 00:00 local fall on different days regardless of the 24 h distance', () => {
    const o = { tag: 'en-GB', tz: TZ };
    const now = at('2026-12-12T23:30:00Z'); // 00:30 on the 13th in Berlin
    expect(presenceText(seen('2026-12-12T22:59:00Z'), now, o)).toBe('last seen yesterday at 23:59'); // 23:59 local on the 12th
    expect(presenceText(seen('2026-12-12T23:00:00Z'), now, o)).toBe('last seen today at 00:00'); // 00:00 local on the 13th
  });

  it('DST edge: "yesterday" across the 23 h spring-forward day and the 25 h autumn day', () => {
    const o = { tag: 'en-GB', tz: TZ };
    // 2026-03-29 is 23 h long in Berlin. Seen 2026-03-28 23:30 local (22:30Z), now 2026-03-29 23:30 local (21:30Z): 23 h apart, still yesterday
    expect(presenceText(seen('2026-03-28T22:30:00Z'), at('2026-03-29T21:30:00Z'), o)).toBe('last seen yesterday at 23:30');
    // 2026-10-25 is 25 h long. Seen 2026-10-25 00:10 local (22:10Z on the 24th), now 2026-10-25 23:50 local (22:50Z): 24 h 40 min apart but the same day
    expect(presenceText(seen('2026-10-24T22:10:00Z'), at('2026-10-25T22:50:00Z'), o)).toBe('last seen today at 00:10');
    // seen 2026-10-24 23:50 local (21:50Z), now 2026-10-25 00:05 local (22:05Z): yesterday even though only 15 min passed
    expect(presenceText(seen('2026-10-24T21:50:00Z'), at('2026-10-24T22:05:00Z'), o)).toBe('last seen yesterday at 23:50');
  });

  it('a timestamp slightly in the future (clock skew) reads as today', () => {
    expect(presenceText(seen('2026-12-12T12:05:00Z'), at('2026-12-12T12:00:00Z'), { tag: 'en-GB', tz: 'UTC' })).toBe('last seen today at 12:05');
  });

  it('is localised: ru and uk strings and their own date/time formats', () => {
    const now = at('2026-12-12T15:00:00Z');
    setDict(ru, 'ru');
    expect(presenceText({ online: true, lastSeenAt: null }, now, { tag: 'ru', tz: TZ })).toBe('в сети');
    expect(presenceText(seen('2026-12-12T13:32:00Z'), now, { tag: 'ru', tz: TZ })).toBe('был(а) в сети сегодня в 14:32');
    expect(presenceText(seen('2026-12-09T08:05:00Z'), now, { tag: 'ru', tz: TZ })).toMatch(/^был\(а\) в сети 9 дек\.? в 09:05$/);
    setDict(uk, 'uk');
    expect(presenceText(seen('2026-12-11T19:10:00Z'), now, { tag: 'uk', tz: TZ })).toBe('був(ла) у мережі вчора о 20:10');
    expect(presenceText({ online: true, lastSeenAt: null }, now, { tag: 'uk', tz: TZ })).toBe('у мережі');
  });
});
