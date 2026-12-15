import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CUSTOM, themeVars } from '../features/themes/palettes';
import { applyTheme, chooseCustom, chooseTheme, customThemes, initPrefs, theme } from './prefs';

const metas = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((m) => m.getAttribute('content'));

describe('applyTheme / theme-color metas', () => {
  beforeEach(() => {
    document.head.innerHTML = `<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#17212b">`;
    document.documentElement.removeAttribute('data-theme');
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
  });
  it('explicit dark/light overrides BOTH metas; system restores each to its own media colour', () => {
    applyTheme('dark');
    expect(metas()).toEqual(['#17212b', '#17212b']);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    applyTheme('light');
    expect(metas()).toEqual(['#ffffff', '#ffffff']);
    applyTheme('system');
    expect(metas()).toEqual(['#ffffff', '#17212b']);
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });
});

describe('derived themes (features/themes)', () => {
  const root = document.documentElement;
  beforeEach(() => {
    document.head.innerHTML = `<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#17212b">`;
    root.removeAttribute('data-theme');
    root.removeAttribute('data-palette');
    root.removeAttribute('style');
    localStorage.clear();
    customThemes.value = DEFAULT_CUSTOM;
  });
  it('data-theme stays the KIND, data-palette is the theme, the variables are inline and the browser bar follows --bg', () => {
    applyTheme('ocean');
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.getAttribute('data-palette')).toBe('ocean');
    const bg = root.style.getPropertyValue('--bg');
    expect(bg).toMatch(/^#[0-9a-f]{6}$/);
    expect(metas()).toEqual([bg, bg]);
    applyTheme('paper');
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.style.getPropertyValue('--accent-fg')).not.toBe('');
  });
  it('light, dark and system carry no inline variables (base.css owns them) and data-palette names them', () => {
    applyTheme('plum');
    applyTheme('dark');
    expect(root.getAttribute('style') ?? '').toBe('');
    expect(root.getAttribute('data-palette')).toBe('dark');
    applyTheme('system');
    expect(root.hasAttribute('data-theme')).toBe(false);
    expect(root.getAttribute('data-palette')).toBe('system');
  });
  it('a custom theme is saved on this device, applied live, clamped, and restored by initPrefs', async () => {
    chooseTheme('custom-dark');
    chooseCustom('dark', { h: 400, t: 5 });
    expect(customThemes.value.dark).toEqual({ h: 40, t: 1 });
    expect(JSON.parse(localStorage.getItem('theme-custom')!).dark).toEqual({ h: 40, t: 1 });
    const live = root.style.getPropertyValue('--accent');
    chooseCustom('dark', { h: 200, t: 0.2 });
    expect(root.style.getPropertyValue('--accent')).not.toBe(live);
    customThemes.value = DEFAULT_CUSTOM;
    root.removeAttribute('style');
    await initPrefs();
    expect(theme.value).toBe('custom-dark');
    expect(customThemes.value.dark).toEqual({ h: 200, t: 0.2 });
    expect(root.style.getPropertyValue('--accent')).toBe(themeVars('custom-dark', customThemes.value)!['--accent']);
  });
  it('an unknown or damaged saved value falls back to system / the defaults', async () => {
    localStorage.setItem('theme', 'neon');
    localStorage.setItem('theme-custom', '{nope');
    await initPrefs();
    expect(theme.value).toBe('system');
    expect(customThemes.value).toEqual(DEFAULT_CUSTOM);
  });
});
