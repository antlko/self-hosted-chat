import { signal } from '@preact/signals';
import { type Lang, LANGS, detectLang, setLang } from '../i18n';
import { lsGet, lsSet } from './storage';

export type Theme = 'system' | 'light' | 'dark';
export const theme = signal<Theme>('system');

const DARK_BAR = '#17212b';
const LIGHT_BAR = '#ffffff';

/**
 * index.html carries one theme-color meta per prefers-color-scheme. With an explicit app theme both must show that theme's colour
 * (the OS media query would otherwise win); with 'system' each keeps the colour of its own media.
 */
export function setThemeColorMetas(t: Theme): void {
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const mediaDark = (m.getAttribute('media') ?? '').includes('dark');
    const dark = t === 'system' ? mediaDark : t === 'dark';
    m.setAttribute('content', dark ? DARK_BAR : LIGHT_BAR);
  });
}

export function applyTheme(t: Theme): void {
  theme.value = t;
  const el = document.documentElement;
  if (t === 'system') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', t);
  setThemeColorMetas(t);
}

export function chooseTheme(t: Theme): void {
  lsSet('theme', t);
  applyTheme(t);
}

export async function chooseLang(l: Lang): Promise<void> {
  lsSet('lang', l);
  await setLang(l);
}

/** Reads saved theme/language (or navigator.language) and applies them. Resolves once the dictionary is loaded. */
export async function initPrefs(): Promise<void> {
  const th = lsGet('theme');
  applyTheme(th === 'light' || th === 'dark' ? th : 'system');
  const saved = lsGet('lang');
  const l = saved && (LANGS as readonly string[]).includes(saved) ? (saved as Lang) : detectLang(navigator.language);
  await setLang(l);
}
