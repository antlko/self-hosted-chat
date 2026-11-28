import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTheme } from './prefs';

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
