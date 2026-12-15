import { cleanup, fireEvent, render, screen, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { customThemes, initPrefs, theme } from '../../app/prefs';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { DEFAULT_CUSTOM } from './palettes';
import { ThemesScreen } from './ThemesScreen';
import { thStrings } from './strings';

const root = document.documentElement;
beforeEach(async () => {
  setDict(en, 'en');
  localStorage.clear();
  root.removeAttribute('style');
  customThemes.value = DEFAULT_CUSTOM;
  await initPrefs();
});
afterEach(cleanup);

describe('ThemesScreen', () => {
  it('offers System, Light, Dark, two more of each kind and the two custom themes, with a preview card each', () => {
    render(<ThemesScreen />);
    const ids = [...document.querySelectorAll<HTMLElement>('.th-card')].map((b) => b.dataset.themeId);
    expect(ids).toEqual(['system', 'light', 'paper', 'mint', 'custom-light', 'dark', 'ocean', 'plum', 'custom-dark']);
    for (const b of document.querySelectorAll('.th-card')) expect(b.querySelector('.th-mock')).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^System/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('a tap applies and saves the theme (kind in data-theme, id in data-palette); no editor for a fixed theme', () => {
    render(<ThemesScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Deep ocean' }));
    expect(theme.value).toBe('ocean');
    expect(localStorage.getItem('theme')).toBe('ocean');
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.getAttribute('data-palette')).toBe('ocean');
    expect(screen.getByRole('radio', { name: 'Deep ocean' }).getAttribute('aria-checked')).toBe('true');
    expect(document.querySelector('.th-editor')).toBeNull();
  });

  it('Custom dark opens the editor: a preset hue and the sliders change the theme at once, Reset restores the defaults', () => {
    render(<ThemesScreen />);
    fireEvent.click(screen.getByRole('radio', { name: 'Custom dark' }));
    const ed = within(screen.getByTestId('th-editor-dark'));
    const before = root.style.getPropertyValue('--accent');
    fireEvent.click(ed.getByRole('radio', { name: 'Orange' }));
    expect(customThemes.value.dark.h).toBe(25);
    expect(root.style.getPropertyValue('--accent')).not.toBe(before);
    fireEvent.input(ed.getByLabelText('Background tint'), { target: { value: '80' } });
    expect(customThemes.value.dark.t).toBe(0.8);
    fireEvent.input(ed.getByLabelText('Hue'), { target: { value: '200' } });
    expect(customThemes.value.dark.h).toBe(200);
    fireEvent.click(ed.getByTestId('th-reset'));
    expect(customThemes.value.dark).toEqual(DEFAULT_CUSTOM.dark);
    expect(JSON.parse(localStorage.getItem('theme-custom')!).dark).toEqual(DEFAULT_CUSTOM.dark);
  });

  it('every string exists in en, ru and uk', () => {
    for (const l of ['ru', 'uk'] as const) expect(Object.keys(thStrings[l]).sort()).toEqual(Object.keys(thStrings.en).sort());
  });
});
