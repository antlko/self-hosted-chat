import { cleanup, fireEvent, render, screen } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const startCall = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../calls/loader', () => ({ startCall }));

import { path } from '../../app/router';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { callsAvailable, inCall } from '../calls/host';
import { GroupInfo } from './GroupInfo';
import { infoStrings } from './infoStrings';

const member = (id: string, o: Partial<MemberView> = {}): MemberView => ({ userId: id, deviceId: 'd', name: id, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false, ...o });
const mk = (kind: 'direct' | 'group', role: 'admin' | 'member', o: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    chatId: 'c', kind, state: 'active', name: 'N', title: 'N', role, unread: 0, lastActivityTs: 1, lastMessage: null,
    members: [member('me', { self: true, trust: 'self', role }), member('bob')], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false, ...o,
  }) as ChatSummary;

beforeEach(() => {
  setDict(en, 'en');
  setEngineForTests({ me: { userId: 'me' }, getProfile: async () => ({ name: 'Me' }), setOpenChat: () => undefined, getChat: () => undefined } as unknown as Engine);
  callsAvailable.value = true;
  inCall.value = false;
  startCall.mockClear();
  history.replaceState({ depth: 1 }, '', '/c/c/info');
  path.value = '/c/c/info';
});
afterEach(cleanup);

const tiles = () => [...document.querySelectorAll('.info-tile')].map((b) => b.getAttribute('aria-label') ?? b.textContent);

describe('profile / group info: quick-action tiles', () => {
  it('a direct chat: Message, Call, Video and Background; Message goes to the chat, the calls start with the peer', () => {
    chats.value = [mk('direct', 'member')];
    render(<GroupInfo chatId="c" />);
    expect(tiles()).toEqual(['Message', 'Voice call', 'Video call', 'Chat background']);
    fireEvent.click(screen.getByTestId('info-call'));
    expect(startCall).toHaveBeenCalledWith('c', 'bob', false);
    fireEvent.click(screen.getByTestId('info-video'));
    expect(startCall).toHaveBeenLastCalledWith('c', 'bob', true);
    fireEvent.click(screen.getByTestId('info-message'));
    expect(path.value).toBe('/c/c');
  });
  it('no call tiles when calls are unavailable, while in a call (disabled) or when the chat is blocked', () => {
    callsAvailable.value = false;
    chats.value = [mk('direct', 'member')];
    render(<GroupInfo chatId="c" />);
    expect(screen.queryByTestId('info-call')).toBeNull();
    cleanup();
    callsAvailable.value = true;
    inCall.value = true;
    render(<GroupInfo chatId="c" />);
    expect((screen.getByTestId('info-call') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    chats.value = [mk('direct', 'member', { blockedBy: ['bob'] })];
    render(<GroupInfo chatId="c" />);
    expect(screen.queryByTestId('info-call')).toBeNull();
  });
  it('a group: Add people, Invite links and Photo only where allowed; never Message or calls', () => {
    chats.value = [mk('group', 'admin')];
    render(<GroupInfo chatId="c" />);
    expect(tiles()).toEqual(['Add people', 'Manage invite links', 'Chat background', 'Photo, colour or remove']);
    cleanup();
    chats.value = [mk('group', 'member')];
    render(<GroupInfo chatId="c" />);
    expect(tiles()).toEqual(['Add people', 'Chat background']);
  });
  it('the destructive actions sit in one card at the bottom', () => {
    chats.value = [mk('group', 'member')];
    render(<GroupInfo chatId="c" />);
    const acts = [...document.querySelectorAll('.info-acts .info-act')].map((b) => [b.textContent, b.classList.contains('danger')]);
    expect(acts).toEqual([['Archive', false], ['Delete chat', true], ['Leave chat', true]]);
  });
  it('every tile label exists in en, ru and uk', () => {
    for (const l of ['en', 'ru', 'uk'] as const) for (const k of Object.keys(infoStrings.en)) expect((infoStrings[l] as Record<string, string>)[k]).toBeTruthy();
  });
});
