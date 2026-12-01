import { render } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAvatarCache, profileVersion } from '../../app/profile';
import { chats, lockCleanup, mergeChats } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { ChatList } from './ChatList';

vi.mock('../../app/profile', async (orig) => {
  const m = await orig<typeof import('../../app/profile')>();
  return { ...m, avatarSrc: vi.fn(m.avatarSrc) };
});
const profile = await import('../../app/profile');
const spy = vi.mocked(profile.avatarSrc);

const N = 40;
const chat = (i: number, key = 'k' + i): ChatSummary => ({
  chatId: 'c' + i, kind: 'direct', state: 'active', name: null, title: 'Chat ' + i, avatar: 'QUJD' + key, avatarKey: key, role: 'admin', unread: 0, lastActivityTs: 1000 - i,
  lastMessage: { kind: 'text', preview: 'hi', ts: 1, outgoing: false },
  members: [{ userId: 'u' + i, deviceId: 'd', name: 'N' + i, avatar: 'QUJD' + key, avatarKey: key, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false }],
  waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false,
});

describe('chat rows and profile photos', () => {
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return this.parentElement ? [...this.parentElement.children].indexOf(this) * 72 : 0; } });
    lockCleanup();
    clearAvatarCache();
    spy.mockClear();
  });

  it('a profile event re-renders no row; a changed photo re-renders exactly that row (and shows the new image)', async () => {
    chats.value = mergeChats([], Array.from({ length: N }, (_, i) => chat(i)));
    render(<ChatList />);
    expect(spy).toHaveBeenCalledTimes(N);
    const img = (i: number) => document.querySelector(`li[data-id="c${i}"] img.avatar-img`) as HTMLImageElement;
    expect(img(7).getAttribute('src')).toBe('data:image/jpeg;base64,QUJDk7');
    spy.mockClear();
    profileVersion.value++; // what the engine's `profile` event does
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).not.toHaveBeenCalled();
    // the engine hands out a new summary object for the one chat whose contact changed
    chats.value = mergeChats(chats.value, Array.from({ length: N }, (_, i) => (i === 7 ? chat(7, 'new') : chats.value[i]!)));
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toBe('u7');
    expect(img(7).getAttribute('src')).toBe('data:image/jpeg;base64,QUJDnew');
    expect(img(8).getAttribute('src')).toBe('data:image/jpeg;base64,QUJDk8');
  });
});
