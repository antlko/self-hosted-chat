import { cleanup, render, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { iv } from '../chats/inviteStrings';
import { ChatView } from './ChatView';

vi.mock('../wallpaper/Layer', () => ({ WallpaperLayer: () => <div class="wp" /> }));
vi.mock('../composer/Composer', () => ({ Composer: () => <div class="composer" /> }));

const self = { userId: 'u1', name: 'Me', self: true, left: false } as unknown as MemberView;
const mk = (o: Partial<ChatSummary>): ChatSummary =>
  ({ chatId: 'c', kind: 'direct', state: 'active', title: 'T', members: [self], waitingForJoin: true, blockedBy: [], draft: '', lastMessage: null, ...o }) as unknown as ChatSummary;

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({
    me: { userId: 'u1', deviceId: 'd' },
    setOpenChat: vi.fn(),
    loadLatest: async () => ({ messages: [], hasMore: false }),
    loadBefore: async () => ({ messages: [], hasMore: false }),
    presenceOf: () => undefined,
    subscribe: () => () => undefined,
  } as unknown as Engine);
});
afterEach(cleanup);

const show = async (c: ChatSummary) => {
  chats.value = [c];
  const r = render(<ChatView chatId="c" active />);
  await waitFor(() => expect(r.container.querySelector('.chat-stage')).toBeTruthy());
  return r.container;
};
const status = (c: Element) => c.querySelector('.who-status')!.textContent;
const last = { kind: 'text', preview: 'hi', ts: 1, outgoing: true } as unknown as ChatSummary['lastMessage'];

describe('waiting for someone to join', () => {
  it('direct chat nobody joined: composer replaced by an explanation, header still says waiting', async () => {
    const c = await show(mk({}));
    expect(c.querySelector('.composer')).toBeNull();
    expect(c.querySelector('[data-testid="awaiting-peer"]')!.textContent).toBe(iv('waitingDirect'));
    expect(status(c)).toBe(en['chats.waiting']);
  });

  it('direct chat whose peer joined and left keeps the composer (unchanged behaviour)', async () => {
    const c = await show(mk({ members: [self, { userId: 'u2', name: 'B', self: false, left: true } as unknown as MemberView] }));
    expect(c.querySelector('.composer')).toBeTruthy();
    expect(c.querySelector('[data-testid="awaiting-peer"]')).toBeNull();
  });

  it('direct chat with a joined peer has the composer', async () => {
    const c = await show(mk({ waitingForJoin: false, members: [self, { userId: 'u2', name: 'B', self: false, left: false } as unknown as MemberView] }));
    expect(c.querySelector('.composer')).toBeTruthy();
  });

  it('group with no message yet: still "waiting", composer enabled', async () => {
    const c = await show(mk({ kind: 'group' }));
    expect(status(c)).toBe(en['chats.waiting']);
    expect(c.querySelector('.composer')).toBeTruthy();
  });

  it('group after its first message: no "waiting" line even with nobody joined', async () => {
    const c = await show(mk({ kind: 'group', lastMessage: last }));
    expect(status(c)).not.toBe(en['chats.waiting']);
    expect(c.querySelector('.composer')).toBeTruthy();
  });
});
