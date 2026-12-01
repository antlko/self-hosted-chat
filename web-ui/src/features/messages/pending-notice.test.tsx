import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, MemberView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { PendingNotice } from './PendingNotice';

const member = (o: Partial<MemberView>): MemberView => ({ userId: 'u2', deviceId: 'd2', role: 'member', left: false, self: false, trust: 'awaiting', keyChanged: false, newMemberPending: true, ...o }) as MemberView;
const chat = (o: Partial<ChatSummary>, members: MemberView[]): ChatSummary => ({ chatId: 'c1', kind: 'direct', state: 'active', members, ...o }) as unknown as ChatSummary;

let accept: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setDict(en, 'en');
  accept = vi.fn(async () => undefined);
  setEngineForTests({ acceptMember: accept } as unknown as Engine);
});

describe('pending contact notice (restored account)', () => {
  it('a direct chat with a contact waiting for confirmation shows one tap to confirm, and the tap accepts exactly that member in that chat', async () => {
    render(<PendingNotice chat={chat({}, [member({ userId: 'self', self: true, newMemberPending: false, trust: 'self' }), member({})])} />);
    expect(screen.getByText('To read messages from this contact, confirm them.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(accept).toHaveBeenCalledTimes(1));
    expect(accept).toHaveBeenCalledWith('c1', 'u2');
  });

  it('shows nothing when nobody is pending, in groups (the info screen handles those), in closed chats, or while a key change is blocking', () => {
    const none = render(<PendingNotice chat={chat({}, [member({ newMemberPending: false, trust: 'verified' })])} />);
    expect(none.container.querySelector('.pending-notice')).toBeNull();
    none.unmount();
    const group = render(<PendingNotice chat={chat({ kind: 'group' }, [member({})])} />);
    expect(group.container.querySelector('.pending-notice')).toBeNull();
    group.unmount();
    const closed = render(<PendingNotice chat={chat({ state: 'left' }, [member({})])} />);
    expect(closed.container.querySelector('.pending-notice')).toBeNull();
    closed.unmount();
    const changed = render(<PendingNotice chat={chat({}, [member({ keyChanged: true })])} />);
    expect(changed.container.querySelector('.pending-notice')).toBeNull();
    changed.unmount();
    const left = render(<PendingNotice chat={chat({}, [member({ left: true })])} />);
    expect(left.container.querySelector('.pending-notice')).toBeNull();
  });
});
