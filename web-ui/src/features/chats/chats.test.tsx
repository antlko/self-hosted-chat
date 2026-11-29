import { render, screen, waitFor } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chats } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { createFlip } from '../../ui/flip';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { ChatList } from './ChatList';
import { previewOf } from './ChatRow';
import { InviteActions } from './InviteActions';

const chat = (id: string, ts: number): ChatSummary => ({
  chatId: id, kind: 'direct', state: 'active', name: null, title: `Chat ${id}`, role: 'admin', unread: 0, lastActivityTs: ts, lastMessage: { kind: 'text', preview: `hi ${id}`, ts, outgoing: false }, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false,
});

describe('chat-list preview labels', () => {
  const withLast = (kind: 'photo' | 'voice', preview: string): ChatSummary => ({ ...chat('x', 1), lastMessage: { kind, preview, ts: 1, outgoing: false } });
  it('photo and voice get a localized label (en/ru/uk); a caption wins for photos', () => {
    setDict(en, 'en');
    expect(previewOf(withLast('photo', ''))).toBe('Photo');
    expect(previewOf(withLast('photo', 'sunset'))).toBe('sunset');
    expect(previewOf(withLast('voice', '0:12'))).toContain('Voice message');
    expect(previewOf(withLast('voice', '0:12'))).toContain('0:12');
    setDict(ru, 'ru');
    expect(previewOf(withLast('photo', ''))).toBe('Фото');
    expect(previewOf(withLast('voice', '1:05'))).toContain('Голосовое сообщение');
    setDict(uk, 'uk');
    expect(previewOf(withLast('voice', '1:05'))).toContain('Голосове повідомлення');
    setDict(en, 'en');
  });
});

describe('createFlip', () => {
  it('animates only elements whose position changed, using transform only', () => {
    const els = ['a', 'b'].map((id) => ({ id, el: document.createElement('div') }));
    const pos: Record<string, number> = { a: 0, b: 72 };
    const flip = createFlip({ top: (el) => pos[els.find((e) => e.el === el)!.id]! });
    flip.snapshot(els);
    pos.a = 72;
    pos.b = 0;
    const moved = flip.play(els);
    expect(moved.sort()).toEqual(['a', 'b']);
    expect(els[0]!.el.style.transition).toContain('transform 220ms');
    expect(els[0]!.el.style.transform).toBe(''); // inverted, then released to animate to its place
    expect(flip.play(els)).toEqual([]);
  });
  it('does nothing under reduced motion', () => {
    const el = document.createElement('div');
    let y = 0;
    const flip = createFlip({ top: () => y, reduced: () => true });
    flip.snapshot([{ id: 'a', el }]);
    y = 100;
    expect(flip.play([{ id: 'a', el }])).toEqual([]);
    expect(el.style.transform).toBe('');
  });
});

describe('ChatList', () => {
  beforeEach(() => {
    // jsdom has no layout: derive offsetTop from DOM order
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get() {
        return this.parentElement ? [...this.parentElement.children].indexOf(this) * 72 : 0;
      },
    });
  });
  it('lists newest activity first and plays FLIP when the order changes', async () => {
    chats.value = [chat('a', 3), chat('b', 2), chat('c', 1)];
    render(<ChatList />);
    const order = () => [...document.querySelectorAll('li[data-id]')].map((l) => (l as HTMLElement).dataset.id);
    expect(order()).toEqual(['a', 'b', 'c']);
    chats.value = [chat('c', 9), chat('a', 3), chat('b', 2)];
    await waitFor(() => expect(order()).toEqual(['c', 'a', 'b']));
    const c = document.querySelector('li[data-id="c"]') as HTMLElement;
    expect(c.style.transition).toContain('transform');
    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
  });
  it('empty state shows only the New chat button', () => {
    chats.value = [];
    render(<ChatList />);
    expect(screen.getAllByRole('button', { name: 'New chat' }).length).toBe(1);
  });
});

describe('InviteActions', () => {
  it('Copy writes to the clipboard and flashes "Copied"', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, share: undefined });
    render(<InviteActions link="https://x/j#abc" />);
    screen.getByRole('button', { name: 'Copy' }).click();
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('https://x/j#abc');
  });
  it('Share falls back to copying when navigator.share is missing, and uses it when present', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { unmount } = render(<InviteActions link="L1" />);
    screen.getByRole('button', { name: 'Share' }).click();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('L1'));
    unmount();
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText }, share });
    render(<InviteActions link="L2" />);
    screen.getByRole('button', { name: 'Share' }).click();
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: 'L2' })));
    expect(writeText).not.toHaveBeenCalledWith('L2');
    vi.unstubAllGlobals();
  });
});
