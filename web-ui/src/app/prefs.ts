import { signal } from '@preact/signals';
import { type Lang, LANGS, detectLang, setLang } from '../i18n';
import { lsGet, lsSet } from './storage';
import { type Custom, type Kind, type Theme, DEFAULT_CUSTOM, KIND_OF, VAR_NAMES, clampCustom, isTheme, themeVars } from '../features/themes/palettes';

export type { Theme };
/** The chosen theme (features/themes/palettes.ts: system, light, dark, four more, custom light / custom dark). Saved on this device only. */
export const theme = signal<Theme>('system');
/** The two custom themes' accent hue and background tint, saved on this device. */
export const customThemes = signal<Record<Kind, Custom>>(DEFAULT_CUSTOM);

const DARK_BAR = '#17212b';
const LIGHT_BAR = '#ffffff';

/** 'light' / 'dark': what the theme looks like (canvas art, colour-scheme); 'system' follows the OS. */
export const themeKind = (t: Theme): Kind | 'system' => KIND_OF[t];

/**
 * index.html carries one theme-color meta per prefers-color-scheme. With an explicit app theme both must show that theme's colour
 * (the OS media query would otherwise win); with 'system' each keeps the colour of its own media.
 */
export function setThemeColorMetas(t: Theme, bar?: string): void {
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const mediaDark = (m.getAttribute('media') ?? '').includes('dark');
    const dark = t === 'system' ? mediaDark : KIND_OF[t] === 'dark';
    m.setAttribute('content', t === 'system' || !bar ? (dark ? DARK_BAR : LIGHT_BAR) : bar);
  });
}

/**
 * data-theme = the KIND of the active theme ('light' | 'dark'; absent for 'system'), data-palette = the theme itself (an id, 'system' included).
 * A derived theme (everything but system / light / dark, whose variables are in base.css) sets its variables inline on <html>.
 */
export function applyTheme(t: Theme): void {
  theme.value = t;
  const el = document.documentElement;
  const kind = KIND_OF[t];
  if (kind === 'system') el.removeAttribute('data-theme');
  else el.setAttribute('data-theme', kind);
  el.setAttribute('data-palette', t);
  for (const v of VAR_NAMES) el.style.removeProperty(v);
  const vars = themeVars(t, customThemes.value);
  if (vars) for (const v of VAR_NAMES) el.style.setProperty(v, vars[v]);
  setThemeColorMetas(t, vars?.['--bg']);
}

export function chooseTheme(t: Theme): void {
  lsSet('theme', t);
  applyTheme(t);
}

/** The accent hue / background tint of a custom theme; applied at once when that theme is the active one. */
export function chooseCustom(kind: Kind, c: Custom): void {
  const v = clampCustom(c, kind);
  customThemes.value = { ...customThemes.value, [kind]: v };
  lsSet('theme-custom', JSON.stringify(customThemes.value));
  if (theme.peek() === `custom-${kind}`) applyTheme(theme.peek());
}

function loadCustom(): Record<Kind, Custom> {
  try {
    const o = JSON.parse(lsGet('theme-custom') ?? '{}') as Record<string, unknown>;
    return { dark: clampCustom(o?.dark, 'dark'), light: clampCustom(o?.light, 'light') };
  } catch {
    return DEFAULT_CUSTOM;
  }
}

export async function chooseLang(l: Lang): Promise<void> {
  lsSet('lang', l);
  await setLang(l);
}

/** Reads saved theme/language (or navigator.language) and applies them. Resolves once the dictionary is loaded. */
export async function initPrefs(): Promise<void> {
  customThemes.value = loadCustom();
  const th = lsGet('theme');
  applyTheme(isTheme(th) ? th : 'system');
  const saved = lsGet('lang');
  const l = saved && (LANGS as readonly string[]).includes(saved) ? (saved as Lang) : detectLang(navigator.language);
  await setLang(l);
}
