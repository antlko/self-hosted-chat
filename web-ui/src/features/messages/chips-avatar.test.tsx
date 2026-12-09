import { cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearAvatarCache, ownProfile } from '../../app/profile';
import { lockCleanup, setEngineForTests } from '../../app/state';
import type { Engine, MessageView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Chips } from './Chips';

const msg = {
  key: 'c:1', chatId: 'c', seq: 1, clientMsgId: 'cm1', senderUserId: 'u', outgoing: false, ts: 1, kind: 'text', state: 'ok',
  reactions: [{ emoji: '👍', userIds: ['u', 'me', 'w'], mine: true }],
  myReaction: { emoji: '👍', pending: false },
} as unknown as MessageView;
const members = [
  { userId: 'me', name: 'Me', self: true },
  { userId: 'u', name: 'Alice', self: false, avatar: 'QUJDYWxpY2U=', avatarKey: 'ka' },
  { userId: 'w', name: 'Walt', self: false },
];

describe('reaction chips show profile photos', () => {
  beforeEach(() => {
    setDict(en, 'en');
    lockCleanup();
    clearAvatarCache();
    ownProfile.value = null;
    setEngineForTests({
      me: { userId: 'me' },
      getChat: () => ({ chatId: 'c', members }),
      getProfile: async () => ({ name: 'Me', avatar: 'TUVNRQ==' }),
      contactAvatar: (id: string) => (id === 'u' ? 'QUxJQ0U=' : undefined),
      subscribe: () => () => undefined,
    } as unknown as Engine);
  });
  afterEach(cleanup);

  it('a reactor with a photo shows it (live contact photo), mine shows my own photo, one without a photo keeps the letter', async () => {
    const { container } = render(<Chips msg={msg} />);
    const avatars = () => [...container.querySelectorAll<HTMLElement>('.rx-who .avatar')];
    expect(avatars()).toHaveLength(3);
    expect(avatars()[0]!.querySelector('img')!.getAttribute('src')).toBe('data:image/jpeg;base64,QUxJQ0U=');
    await waitFor(() => expect(avatars()[1]!.querySelector('img')?.getAttribute('src')).toBe('data:image/jpeg;base64,TUVNRQ=='));
    expect(avatars()[2]!.querySelector('img')).toBeNull();
    expect(avatars()[2]!.textContent).toBe('W');
  });

  it('falls back to the chat member photo when the contact store has none', () => {
    setEngineForTests({ me: { userId: 'me' }, getChat: () => ({ chatId: 'c', members }), getProfile: async () => undefined, contactAvatar: () => undefined, subscribe: () => () => undefined } as unknown as Engine);
    const { container } = render(<Chips msg={msg} />);
    expect(container.querySelector('.rx-who .avatar img')!.getAttribute('src')).toBe('data:image/jpeg;base64,QUJDYWxpY2U=');
  });
});
