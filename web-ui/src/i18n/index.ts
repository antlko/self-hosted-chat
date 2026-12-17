import { signal } from '@preact/signals';
import en from './en.json';

export type Lang = 'en' | 'ru' | 'uk';
export const LANGS: readonly Lang[] = ['en', 'ru', 'uk'];
export type Dict = Record<string, string>;

const base: Dict = en;
let dict: Dict = base;
let rules: Intl.PluralRules | null = null;

/** Reactive: components that call t()/plural() re-render when the language changes. */
export const lang = signal<Lang>('en');

const loaders: Record<Lang, () => Promise<Dict>> = {
  en: async () => base,
  ru: async () => (await import('./ru.json')).default,
  uk: async () => (await import('./uk.json')).default,
};

/** Maps a BCP-47 tag (navigator.language) to a supported language, default en. */
export function detectLang(tag: string | undefined | null): Lang {
  const p = (tag ?? '').toLowerCase().split('-')[0];
  return (LANGS as readonly string[]).includes(p ?? '') ? (p as Lang) : 'en';
}

/** First supported language in the browser's preference list (navigator.languages), or null when none is supported ("de", "zh"...): then the person is asked. */
export function matchLang(tags: readonly string[] | undefined | null): Lang | null {
  for (const tag of tags ?? []) {
    const p = (tag ?? '').toLowerCase().split('-')[0];
    if ((LANGS as readonly string[]).includes(p ?? '')) return p as Lang;
  }
  return null;
}

/** The device's preferred supported language, or null. */
export function deviceLang(): Lang | null {
  if (typeof navigator === 'undefined') return null;
  return matchLang(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

export async function setLang(l: Lang): Promise<void> {
  dict = await loaders[l]();
  try {
    rules = new Intl.PluralRules(l);
  } catch {
    rules = null;
  }
  document.documentElement.lang = l;
  lang.value = l;
}

/** Test hook: install a dictionary synchronously. */
export function setDict(d: Dict, l: Lang = 'en'): void {
  dict = d;
  try {
    rules = new Intl.PluralRules(l);
  } catch {
    rules = null;
  }
  lang.value = l;
}

function fmt(s: string, params?: Record<string, string | number>): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

export function t(key: string, params?: Record<string, string | number>): string {
  void lang.value;
  return fmt(dict[key] ?? base[key] ?? key, params);
}

/** `key_<category>` by Intl.PluralRules, falling back to `_other`, then the English text. `{n}` is filled in. */
export function plural(key: string, n: number, params?: Record<string, string | number>): string {
  void lang.value;
  let cat: string;
  try {
    cat = rules ? rules.select(n) : n === 1 ? 'one' : 'other';
  } catch {
    cat = 'other';
  }
  const s = dict[`${key}_${cat}`] ?? dict[`${key}_other`] ?? base[`${key}_${cat}`] ?? base[`${key}_other`] ?? key;
  return fmt(s, { n, ...params });
}

export function currentLang(): Lang {
  return lang.value;
}
