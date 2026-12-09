import { fireEvent, render, screen } from '@testing-library/preact';
import { beforeEach, describe, expect, it } from 'vitest';
import { chats, lockCleanup, mergeChats } from '../../app/state';
import type { ChatSummary } from '../../engine';
import { ChatRow } from './ChatRow';
import { rowMenu } from './rowMenu';

const chat = (i: number, unread = 0): ChatSummary => ({
  chatId: 'c' + i, kind: 'direct', state: 'active', name: null, title: 'Chat ' + i, avatar: null, avatarKey: null, role: 'admin', unread, lastActivityTs: 1000 - i,
  lastMessage: { kind: 'text', preview: 'preview text', ts: 1, outgoing: false },
  members: [{ userId: 'u' + i, deviceId: 'd', name: 'N' + i, avatar: null, avatarKey: null, role: 'member', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false }],
  waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false,
} as unknown as ChatSummary);

describe('avatar-only rail rows', () => {
  beforeEach(() => {
    lockCleanup();
    chats.value = mergeChats([], []);
    rowMenu.value = null;
  });
  it('shows only the avatar and the unread badge; the title is the accessible name and tooltip', () => {
    render(<ChatRow chat={chat(1, 3)} selected={false} locale="en" rail />);
    const a = screen.getByRole('link', { name: 'Chat 1, Unread messages: 3' });
    expect(a.getAttribute('title')).toBe('Chat 1');
    expect(a.querySelector('.av-wrap')).not.toBeNull();
    expect(a.querySelector('.badge')?.textContent).toBe('3');
    expect(a.querySelector('.row-title, .row-preview, time')).toBeNull();
    expect(a.textContent).not.toContain('preview text');
    expect(a.hasAttribute('aria-current')).toBe(false);
  });
  it('marks the selected chat and keeps the context menu', () => {
    render(<ChatRow chat={chat(2)} selected locale="en" rail />);
    const a = screen.getByRole('link', { name: 'Chat 2' });
    expect(a.getAttribute('aria-current')).toBe('page');
    expect(a.classList.contains('selected')).toBe(true);
    fireEvent.contextMenu(a, { clientX: 10, clientY: 10 });
    expect(rowMenu.value?.chat.chatId).toBe('c2');
  });
  it('the full row (no rail) keeps the text', () => {
    render(<ChatRow chat={chat(3)} selected={false} locale="en" />);
    expect(screen.getByText('preview text')).toBeTruthy();
  });
});
