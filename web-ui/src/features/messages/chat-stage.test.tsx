import { cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { ChatView } from './ChatView';

vi.mock('../wallpaper/Layer', () => ({ WallpaperLayer: () => <div class="wp" /> }));
vi.mock('../composer/Composer', () => ({ Composer: () => <div class="composer" /> }));

const chat = { chatId: 'c', kind: 'direct', state: 'active', title: 'Ann', members: [], waitingForJoin: false, blockedBy: [], draft: '', lastMessage: null } as unknown as ChatSummary;

afterEach(cleanup);

describe('chat stage', () => {
  it('the wallpaper is the first child of .chat-stage, and the list and the composer sit inside it', async () => {
    setDict(en, 'en');
    chats.value = [chat];
    setEngineForTests({
      me: { userId: 'u1', deviceId: 'd' },
      setOpenChat: vi.fn(),
      loadLatest: async () => ({ messages: [], hasMore: false }),
      loadBefore: async () => ({ messages: [], hasMore: false }),
      presenceOf: () => undefined,
      subscribe: () => () => undefined,
    } as unknown as Engine);
    const { container } = render(<ChatView chatId="c" active />);
    const stage = container.querySelector('.chat-stage')!;
    expect(stage).toBeTruthy();
    await waitFor(() => expect(stage.firstElementChild?.classList.contains('wp')).toBe(true));
    expect(stage.querySelector(':scope > .chat-body')).toBeTruthy();
    expect(stage.querySelector(':scope > .composer-zone > .composer')).toBeTruthy();
    expect(container.querySelector('header')!.closest('.chat-stage')).toBeNull();
  });

  it('a list that opens at the bottom marks the stage data-at-bottom before any scroll, and drops it on unmount', async () => {
    setDict(en, 'en');
    chats.value = [chat];
    setEngineForTests({
      me: { userId: 'u1', deviceId: 'd' },
      setOpenChat: vi.fn(),
      loadLatest: async () => ({ messages: [], hasMore: false }),
      loadBefore: async () => ({ messages: [], hasMore: false }),
      presenceOf: () => undefined,
      subscribe: () => () => undefined,
    } as unknown as Engine);
    const { container, unmount } = render(<ChatView chatId="c" active />);
    const stage = container.querySelector('.chat-stage')!;
    await waitFor(() => expect(stage.hasAttribute('data-at-bottom')).toBe(true));
    unmount();
    await waitFor(() => expect(stage.hasAttribute('data-at-bottom')).toBe(false));
  });
});
