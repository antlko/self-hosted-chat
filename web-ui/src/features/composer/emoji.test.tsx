import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Composer } from './Composer';
import { ALL, GROUPS, addKeywords, loadRecent, norm, pushRecent, search } from './emoji/data';
import { EN } from './emoji/en';
import { RU } from './emoji/ru';
import { UK } from './emoji/uk';
import { EmojiPicker } from './emoji/Picker';

const keysOf = (table: string) => table.split('\n').filter((l) => l.includes(' ')).map((l) => norm(l.slice(0, l.indexOf(' '))));

describe('emoji dataset', () => {
  it('is a sane curated set: groups, no duplicates, nothing without keywords', () => {
    expect(GROUPS.map((g) => g.id)).toEqual(['smileys', 'people', 'animals', 'food', 'activities', 'travel', 'objects', 'symbols', 'flags']);
    expect(ALL.length).toBeGreaterThan(500);
    const keys = ALL.map((i) => norm(i.e));
    expect(new Set(keys).size).toBe(keys.length);
    expect(ALL.every((i) => i.kw.trim().length > 0)).toBe(true);
    // no emoji (or text) outside the table is ever inserted: nothing here is markup
    expect(ALL.some((i) => /[<>&"']/.test(i.e))).toBe(false);
    expect(Object.keys(EN)).toHaveLength(9);
  });
  it('ru and uk tables cover exactly the same emoji', () => {
    const base = ALL.map((i) => norm(i.e));
    expect(keysOf(RU)).toEqual(base);
    expect(keysOf(UK)).toEqual(base);
  });
  it('search finds by English, Russian and Ukrainian keywords', () => {
    addKeywords(RU);
    addKeywords(UK);
    expect(search('smile').map((i) => i.e)).toContain('😄');
    expect(search('сердце').map((i) => norm(i.e))).toContain('❤');
    expect(search('серце').map((i) => norm(i.e))).toContain('❤');
    expect(search('heart red').map((i) => norm(i.e))).toContain('❤');
    expect(search('zzzzqq')).toEqual([]);
    expect(search('   ')).toEqual([]);
    expect(search('😀').map((i) => i.e)).toContain('😀');
  });
});

describe('recent emoji storage', () => {
  beforeEach(() => localStorage.clear());
  it('persists most-recent-first without duplicates and caps the list', () => {
    pushRecent('😀');
    pushRecent('🔥');
    pushRecent('😀');
    expect(loadRecent()).toEqual(['😀', '🔥']);
    for (let i = 0; i < 50; i++) pushRecent(String.fromCodePoint(0x1f600 + i));
    expect(loadRecent()).toHaveLength(32);
  });
  it('ignores garbage and works without storage at all', () => {
    localStorage.setItem('chat.emoji.recent', '{"x":1}');
    expect(loadRecent()).toEqual([]);
    localStorage.setItem('chat.emoji.recent', JSON.stringify([1, 'a', null, 'b'.repeat(99)]));
    expect(loadRecent()).toEqual(['a']);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadRecent()).toEqual([]);
    expect(() => pushRecent('😀')).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

describe('EmojiPicker', () => {
  beforeEach(() => {
    localStorage.clear();
    setDict(en, 'en');
  });
  const mount = (p: Partial<Parameters<typeof EmojiPicker>[0]> = {}) => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    const r = render(<EmojiPicker onPick={onPick} onClose={onClose} toggle={null} autoFocus={false} {...p} />);
    return { ...r, onPick, onClose };
  };
  it('picks an emoji, remembers it, keeps the pointer press from stealing focus', () => {
    const { container, onPick } = mount();
    const cell = screen.getAllByRole('option')[0]!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    cell.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // the message field (and the phone keyboard) is left alone
    fireEvent.click(cell);
    expect(onPick).toHaveBeenCalledWith('😀');
    expect(loadRecent()).toEqual(['😀']);
    expect(container.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBe('Emoji');
  });
  it('search input may take focus (its mousedown is not prevented) and filters; "smile" finds smileys', async () => {
    mount();
    const box = screen.getByRole('searchbox');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    box.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    fireEvent.input(box, { target: { value: 'smile' } });
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(3));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain('😄');
    expect(screen.getByRole('listbox').getAttribute('aria-label')).toBe('Search results');
    fireEvent.input(box, { target: { value: 'qqqqzz' } });
    expect(await screen.findByText('No emoji found')).toBeTruthy();
  });
  it('finds by the Russian word after the keyword chunk loaded', async () => {
    mount();
    fireEvent.input(screen.getByRole('searchbox'), { target: { value: 'сердце' } });
    await waitFor(() => expect(screen.getAllByRole('option').map((o) => norm(o.textContent!))).toContain('❤'));
  });
  it('arrow keys move between cells with a roving tabindex; Escape: clears the search first, then closes', async () => {
    const { onClose } = mount();
    const cells = () => screen.getAllByRole('option');
    expect(cells().filter((c) => c.tabIndex === 0)).toHaveLength(1);
    cells()[0]!.focus();
    fireEvent.keyDown(cells()[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cells()[1]);
    expect(cells()[1]!.tabIndex).toBe(0);
    expect(cells()[0]!.tabIndex).toBe(-1);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cells()[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(cells()[cells().length - 1]);
    const box = screen.getByRole('searchbox');
    fireEvent.input(box, { target: { value: 'fire' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect((box as HTMLInputElement).value).toBe('');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
  it('shows a Recent row first when there is history, and renders groups progressively', async () => {
    pushRecent('🔥');
    mount();
    expect(screen.getByRole('group', { name: 'Recent' })).toBeTruthy();
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toHaveLength(10);
    // the first paint does not contain every group's cells
    const first = screen.getAllByRole('option').length;
    expect(first).toBeLessThan(ALL.length);
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(ALL.length), { timeout: 3000 });
  });
  it('a tap outside closes it, a tap on the toggle does not', () => {
    const toggle = document.createElement('button');
    document.body.append(toggle);
    const { onClose } = mount({ toggle });
    fireEvent.pointerDown(toggle);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledWith(false);
    toggle.remove();
  });
});

describe('emoji in the Composer', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    localStorage.clear();
    setDict(en, 'en');
    setEngineForTests({ sendText: vi.fn().mockResolvedValue('id'), setDraft: vi.fn().mockResolvedValue(undefined) } as unknown as Engine);
  });
  it('opens lazily, inserts at the caret (middle of the text), keeps the field focused, shows Send, stays open for the next emoji', async () => {
    render(<Composer chatId="c" initialDraft="hello world" onSent={() => undefined} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    box.focus();
    box.setSelectionRange(5, 5);
    const toggle = screen.getByRole('button', { name: 'Emoji' });
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    toggle.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    fireEvent.click(toggle, { detail: 1 });
    const dlg = await screen.findByRole('dialog', { name: 'Emoji' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(dlg).toBeTruthy();
    fireEvent.click(screen.getAllByRole('option')[0]!); // 😀
    expect(box.value).toBe('hello😀 world');
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe('hello😀'.length);
    fireEvent.click(screen.getAllByRole('option')[1]!);
    expect(box.value).toBe('hello😀😃 world');
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
  });
  it('replaces a selection, inserts into an empty field and lets the draft/Send logic see it', async () => {
    render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    const box = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }), { detail: 1 });
    await screen.findByRole('dialog', { name: 'Emoji' });
    fireEvent.click(screen.getAllByRole('option')[0]!);
    expect(box.value).toBe('😀');
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
    box.setSelectionRange(0, box.value.length);
    fireEvent.click(screen.getAllByRole('option')[2]!);
    expect(box.value).toBe('😄');
  });
  it('Escape and a tap outside close the picker', async () => {
    render(<Composer chatId="c" initialDraft="x" onSent={() => undefined} />);
    const toggle = screen.getByRole('button', { name: 'Emoji' });
    fireEvent.click(toggle, { detail: 1 });
    await screen.findByRole('dialog', { name: 'Emoji' });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Emoji' })).toBeNull());
    fireEvent.click(toggle, { detail: 1 });
    await screen.findByRole('dialog', { name: 'Emoji' });
    // the outside-tap listener is attached by an effect that runs after paint: tap until it is there
    await waitFor(() => {
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole('dialog', { name: 'Emoji' })).toBeNull();
    });
  });
  it('switching chats (the Composer is keyed by chat) closes it', async () => {
    const { rerender } = render(<Composer key="a" chatId="a" initialDraft="" onSent={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }), { detail: 1 });
    await screen.findByRole('dialog', { name: 'Emoji' });
    rerender(<Composer key="b" chatId="b" initialDraft="" onSent={() => undefined} />);
    expect(screen.queryByRole('dialog', { name: 'Emoji' })).toBeNull();
  });
  it('a keyboard activation moves focus into the picker', async () => {
    render(<Composer chatId="c" initialDraft="" onSent={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Emoji' }), { detail: 0 });
    await screen.findByRole('dialog', { name: 'Emoji' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('searchbox')));
  });
});
