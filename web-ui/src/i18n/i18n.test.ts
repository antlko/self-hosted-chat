import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import ru from './ru.json';
import uk from './uk.json';
import { detectLang, plural, setDict, t } from './index';

describe('i18n', () => {
  it('detects the language from navigator.language', () => {
    expect(detectLang('ru-RU')).toBe('ru');
    expect(detectLang('uk')).toBe('uk');
    expect(detectLang('de-DE')).toBe('en');
    expect(detectLang(undefined)).toBe('en');
  });
  it('plural categories follow Intl.PluralRules per language', () => {
    setDict(ru, 'ru');
    expect([1, 2, 5, 21, 22, 25].map((n) => plural('chat.members', n))).toEqual(['1 участник', '2 участника', '5 участников', '21 участник', '22 участника', '25 участников']);
    setDict(uk, 'uk');
    expect(plural('chat.members', 3)).toBe('3 учасники');
    setDict(en, 'en');
    expect([1, 2].map((n) => plural('chat.members', n))).toEqual(['1 member', '2 members']);
  });
  it('falls back to _other, then English, then the key', () => {
    setDict({ 'x_other': '{n} things' }, 'ru');
    expect(plural('x', 1)).toBe('1 things');
    expect(plural('chat.members', 1)).toBe('1 member'); // English one
    expect(t('nope.key')).toBe('nope.key');
    expect(t('invite.joined', { name: 'Ann' })).toBe('Ann joined');
    setDict(en, 'en');
  });
  it('all languages have the same keys as en', () => {
    expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(uk).sort()).toEqual(Object.keys(en).sort());
  });
  it('every literal t()/plural() key used in the source exists in en.json', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? (f === 'engine' || f === 'crypto' ? [] : walk(join(d, f))) : /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [join(d, f)] : []));
    const keys = new Set<string>();
    for (const f of walk(join(import.meta.dirname, '..'))) {
      const s = readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\bt\('([a-zA-Z.]+)'/g)) keys.add(m[1]!);
      for (const m of s.matchAll(/\bplural\('([a-zA-Z.]+)'/g)) keys.add(`${m[1]}_other`);
    }
    const missing = [...keys].filter((k) => !(k in en));
    expect(missing).toEqual([]);
  });
});
