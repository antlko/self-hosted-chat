import { act, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { MovedNotice } from './MovedNotice';

const chat = (moved?: ChatSummary['moved']): ChatSummary => ({ chatId: 'c', kind: 'direct', state: 'active', members: [], blockedBy: [], moved }) as unknown as ChatSummary;

/** The notice as ChatView renders it: from the live chat summary. */
function Host() {
  const c = chats.value[0];
  return c ? <MovedNotice chat={c} /> : null;
}

afterEach(() => {
  setDict(en, 'en');
  chats.value = [];
});

describe('MovedNotice', () => {
  it('shows the move text, dismisses through the engine and stays gone', async () => {
    setDict(en, 'en');
    const dismissMoved = vi.fn(async (...args: [string]) => {
      void args;
      chats.value = [chat()]; // the engine persisted `noticed` and re-emitted the summary without `moved`
    });
    setEngineForTests({ dismissMoved } as unknown as Engine);
    chats.value = [chat({ userId: 'u1', kind: 'move', name: 'Ann', verified: true })];
    const { container } = render(<Host />);
    expect(container.textContent).toContain('Ann moved to a new device. Their old device confirmed it, so your verification still holds.');
    expect(container.querySelector('[role="alert"]')).toBeNull(); // not the blocking banner
    fireEvent.click(screen.getByRole('button'));
    await act(async () => undefined);
    expect(dismissMoved).toHaveBeenCalledExactlyOnceWith('u1');
    expect(container.textContent).toBe('');
    // a later summary refresh (reload) without `moved` shows nothing
    chats.value = [chat()];
    await act(async () => undefined);
    expect(container.textContent).toBe('');
  });

  it('recovery wording, and the three locales all have a neutral translated text with the name', () => {
    for (const [d, l] of [[en, 'en'], [ru, 'ru'], [uk, 'uk']] as const) {
      setDict(d, l);
      for (const kind of ['move', 'recovery'] as const) {
        chats.value = [chat({ userId: 'u1', kind, name: 'Ann', verified: true })];
        const { container, unmount } = render(<Host />);
        expect(container.textContent).toContain('Ann');
        expect(container.textContent).not.toContain('chat.moved');
        expect(container.textContent).not.toContain('chat.restored');
        if (l === 'en' && kind === 'recovery') expect(container.textContent).toContain('Ann restored their account with a recovery code. Verification still holds.');
        unmount();
      }
    }
    for (const d of [en, ru, uk]) {
      expect(d['chat.moved']).toContain('{name}');
      expect(d['chat.restored']).toContain('{name}');
    }
  });

  it('an unverified contact gets the neutral wording (no claim about verification), in all locales', () => {
    for (const [d, l] of [[en, 'en'], [ru, 'ru'], [uk, 'uk']] as const) {
      setDict(d, l);
      for (const kind of ['move', 'recovery'] as const) {
        chats.value = [chat({ userId: 'u1', kind, name: 'Ann', verified: false })];
        const { container, unmount } = render(<Host />);
        const text = container.textContent ?? '';
        expect(text).toContain('Ann');
        expect(text).not.toContain('chat.');
        expect(text).not.toMatch(/verification|проверк|перевірк/i);
        if (l === 'en') expect(text).toContain(kind === 'move' ? 'Ann moved to a new device.' : 'Ann restored their account with a recovery code.');
        unmount();
      }
    }
  });

  it('renders nothing without a pending move; falls back to "Unknown" without a name', () => {
    chats.value = [chat()];
    expect(render(<Host />).container.textContent).toBe('');
    chats.value = [chat({ userId: 'u1', kind: 'move', verified: true })];
    expect(render(<Host />).container.textContent).toContain('Unknown moved to a new device');
  });
});
