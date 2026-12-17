import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lang, matchLang, setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { LangPicker, needsLangChoice, orderedLangs, resetLangPickerForTests } from './LangPicker';

beforeEach(() => {
  localStorage.clear();
  resetLangPickerForTests();
  setDict(en, 'en');
});
afterEach(cleanup);

describe('first-open language picker', () => {
  const langs = (l: string[]) => vi.spyOn(navigator, 'languages', 'get').mockReturnValue(l);
  afterEach(() => vi.restoreAllMocks());
  it('is not needed when the device language is supported (it is applied silently)', () => {
    langs(['ru-RU', 'en']);
    expect(needsLangChoice()).toBe(false);
  });
  it('is needed only when no device language is supported and none is saved', () => {
    langs(['de-DE', 'fr']);
    expect(needsLangChoice()).toBe(true);
    localStorage.setItem('lang', 'ru');
    expect(needsLangChoice()).toBe(false);
  });
  it('matchLang takes the first supported entry of the preference list', () => {
    expect(matchLang(['de', 'uk-UA', 'ru'])).toBe('uk');
    expect(matchLang(['de', 'zh-CN'])).toBeNull();
    expect(matchLang([])).toBeNull();
  });
  it('detected language first, the others after it', () => {
    expect(orderedLangs('ru')).toEqual(['ru', 'en', 'uk']);
    expect(orderedLangs('en')).toEqual(['en', 'ru', 'uk']);
  });
  it('shows the three language names (independent of the UI language), detected one first and highlighted', () => {
    render(<LangPicker detected="uk" />);
    const b = screen.getAllByRole('button');
    expect(b.map((x) => x.textContent)).toEqual(['Українська', 'English', 'Русский']);
    expect(b[0]!.className).toContain('primary');
    expect(b[1]!.className).not.toContain('primary');
    expect(b.map((x) => x.getAttribute('lang'))).toEqual(['uk', 'en', 'ru']);
  });
  it('tapping saves the language, applies it and ends the need for the picker', async () => {
    render(<LangPicker detected="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Русский' }));
    expect(localStorage.getItem('lang')).toBe('ru');
    expect(needsLangChoice()).toBe(false);
    await waitFor(() => expect(lang.value).toBe('ru'));
  });
});
