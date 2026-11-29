import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { entry, setEngineForTests, chats } from '../../app/state';
import type { ChatSummary, Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { scanned } from './newchat-join.mock';

// The scanner is a lazy chunk: replace it by a stub that "scans" whatever the test sets.
vi.mock('../onboarding/Scan', () => ({
  Scan: ({ onEntry, onClose }: { onEntry: (e: { kind: 'invite' | 'setup'; value: string }) => void; onClose: () => void }) => (
    <div role="dialog">
      <button type="button" onClick={() => onEntry(scanned.value!)}>
        stub-scan
      </button>
      <button type="button" onClick={onClose}>
        stub-close
      </button>
    </div>
  ),
}));

import { GroupInfo } from './GroupInfo';
import { NewChat } from './NewChat';
import { jn } from './joinStrings';

const CODE = 'B'.repeat(64);
const engineStub = { createChat: vi.fn(), joinWithInvite: vi.fn() };

beforeEach(() => {
  setDict(en, 'en');
  entry.value = { kind: 'none', value: '' };
  setEngineForTests(engineStub as unknown as Engine);
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn() }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const openJoin = () => {
  render(<NewChat />);
  fireEvent.click(screen.getByRole('button', { name: jn('choice') }));
};
const type = (v: string) => fireEvent.input(screen.getByLabelText(jn('label')), { target: { value: v } });

describe('New chat: Join with a link or code', () => {
  it('offers the third choice next to One person and Group', () => {
    render(<NewChat />);
    expect(screen.getByRole('button', { name: jn('choice') })).toBeTruthy();
    expect(screen.getByRole('button', { name: en['newchat.one'] })).toBeTruthy();
    expect(screen.getByRole('button', { name: en['newchat.group'] })).toBeTruthy();
  });

  it('a pasted invite link or bare code hands an invite entry to the existing join flow (Shell)', () => {
    openJoin();
    type(`https://chat.example.com/j#${CODE}`);
    fireEvent.submit(screen.getByLabelText(jn('label')).closest('form')!);
    expect(entry.value).toEqual({ kind: 'invite', value: CODE });
    // busy while the join runs: the button says so and is disabled, a second submit does nothing
    const go = screen.getByRole('button', { name: jn('joining') }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    entry.value = { kind: 'none', value: '' };
    cleanup();
    openJoin();
    type(CODE);
    fireEvent.submit(screen.getByLabelText(jn('label')).closest('form')!);
    expect(entry.value).toEqual({ kind: 'invite', value: CODE });
    const before = entry.value;
    fireEvent.submit(screen.getByLabelText(jn('label')).closest('form')!);
    expect(entry.value).toBe(before);
  });

  it('shows the standard "not an invite" text for junk and for a setup link, and sets no entry', () => {
    openJoin();
    expect((screen.getByRole('button', { name: jn('go') }) as HTMLButtonElement).disabled).toBe(true);
    for (const v of ['hello', 'https://chat.example.com/setup#' + CODE, `https://chat.example.com/setup/#${CODE}`]) {
      type(v);
      fireEvent.submit(screen.getByLabelText(jn('label')).closest('form')!);
      expect(screen.getByRole('alert').textContent).toBe(en['on.err.link']);
      expect(entry.value.kind).toBe('none');
    }
    type('x'); // typing clears the error
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('scan: an invite from the (mocked) scanner joins; a setup QR gets the standard text; the scanner closes either way', async () => {
    openJoin();
    scanned.value = { kind: 'invite', value: CODE };
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }));
    fireEvent.click(await screen.findByText('stub-scan'));
    expect(entry.value).toEqual({ kind: 'invite', value: CODE });
    expect(screen.queryByText('stub-scan')).toBeNull();

    entry.value = { kind: 'none', value: '' };
    scanned.value = { kind: 'setup', value: CODE };
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }));
    fireEvent.click(await screen.findByText('stub-scan'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(en['on.err.link']));
    expect(entry.value.kind).toBe('none');
  });

  it('without a camera API there is no Scan button (paste still works)', () => {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true });
    openJoin();
    expect(screen.queryByRole('button', { name: 'Scan QR code' })).toBeNull();
    expect(screen.getByLabelText(jn('label'))).toBeTruthy();
  });

  it('Create paths are unchanged', async () => {
    engineStub.createChat.mockResolvedValue('c1');
    render(<NewChat />);
    fireEvent.click(screen.getByRole('button', { name: en['newchat.one'] }));
    await waitFor(() => expect(engineStub.createChat).toHaveBeenCalledWith('direct', undefined));
  });
});

const info = (role: 'admin' | 'member', over: Partial<ChatSummary> = {}): ChatSummary => ({
  chatId: 'g1', kind: 'group', state: 'active', name: 'G', title: 'G', role, unread: 0, lastActivityTs: 1, lastMessage: null, waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '',
  members: [
    { userId: 'me', deviceId: 'd0', name: undefined, role, left: false, self: true, trust: 'self', keyChanged: false, newMemberPending: false },
    { userId: 'u1', deviceId: 'd1', name: 'Anna', role: role === 'admin' ? 'member' : 'admin', left: false, self: false, trust: 'verified', keyChanged: false, newMemberPending: false },
  ],
  ...over,
} as ChatSummary);

describe('GroupInfo: who sees what', () => {
  it('a plain member sees Add people but neither Remove nor anything admin-only', () => {
    chats.value = [info('member')];
    render(<GroupInfo chatId="g1" />);
    expect(screen.getByRole('button', { name: en['info.add'] })).toBeTruthy();
    expect(screen.queryByRole('button', { name: en['info.remove'] })).toBeNull();
    expect(screen.getByRole('button', { name: en['info.leave'] })).toBeTruthy();
  });
  it('the admin sees both', () => {
    chats.value = [info('admin')];
    render(<GroupInfo chatId="g1" />);
    expect(screen.getByRole('button', { name: en['info.add'] })).toBeTruthy();
    expect(screen.getByRole('button', { name: en['info.remove'] })).toBeTruthy();
  });
  it('a member who left or a closed group is not offered the invite', () => {
    chats.value = [info('member', { state: 'left' as never })];
    render(<GroupInfo chatId="g1" />);
    expect(screen.queryByRole('button', { name: en['info.add'] })).toBeNull();
  });
  it('a direct chat: only its creator, only while the partner is missing', () => {
    chats.value = [info('member', { kind: 'direct', waitingForJoin: true })];
    render(<GroupInfo chatId="g1" />);
    expect(screen.queryByRole('button', { name: en['info.add'] })).toBeNull();
    cleanup();
    chats.value = [info('admin', { kind: 'direct', waitingForJoin: true })];
    render(<GroupInfo chatId="g1" />);
    expect(screen.getByRole('button', { name: en['info.add'] })).toBeTruthy();
  });
});
