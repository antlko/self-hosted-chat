import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lang, setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { LangPicker, needsLangChoice, orderedLangs, resetLangPickerForTests } from './LangPicker';

beforeEach(() => {
  localStorage.clear();
  resetLangPickerForTests();
  setDict(en, 'en');
});
afterEach(cleanup);

describe('first-open language picker', () => {
  it('is needed only while no language is saved', () => {
    expect(needsLangChoice()).toBe(true);
    localStorage.setItem('lang', 'ru');
    expect(needsLangChoice()).toBe(false);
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
