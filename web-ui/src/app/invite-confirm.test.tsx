import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Engine } from '../engine';
import { setDict } from '../i18n';
import en from '../i18n/en.json';

// Shell's children are irrelevant here: only the invite entry logic is under test.
vi.mock('../features/chats/ChatList', () => ({ ChatList: () => null }));
vi.mock('../features/chats/NewChat', () => ({ NewChat: () => null }));
vi.mock('../features/chats/Resizer', () => ({ Resizer: () => null, applyWidth: () => undefined }));
vi.mock('../features/messages/ChatView', () => ({ ChatView: () => null }));
vi.mock('../features/chats/rowMenu', () => ({ RowMenuHost: () => null }));
vi.mock('../ui/AppBanners', () => ({ AppBanners: () => null }));
vi.mock('../ui/overlays', async (orig) => ({ ...(await orig<typeof import('../ui/overlays')>()), OverlayHost: () => null }));
vi.mock('../ui/Toasts', () => ({ Toasts: () => null }));
vi.mock('./goneChat', () => ({ useLeaveDeletedChat: () => undefined }));

import { Shell } from './Shell';
import { clearEntry, entry, openedWith, readEntry, setEngineForTests, setOpenedWithForTests, urlInvite } from './state';

const CODE = 'C'.repeat(64);
const preview = (chatKind: 'direct' | 'group' | null = 'direct', kind: 'chat' | 'registration' = 'chat') =>
  ({ inviteId: 'x', kind, chatKind, expiresAt: 0, inviterFingerprint: 'ab' });
let stub: { previewInvite: ReturnType<typeof vi.fn>; joinWithInvite: ReturnType<typeof vi.fn> };

beforeEach(() => {
  setDict(en, 'en');
  stub = { previewInvite: vi.fn().mockResolvedValue(preview()), joinWithInvite: vi.fn().mockResolvedValue('chat-1') };
  setEngineForTests(stub as unknown as Engine);
  history.replaceState({ depth: 0 }, '', '/');
  clearEntry();
});
afterEach(() => {
  cleanup();
  clearEntry();
});

/** What bootstrap() does for a page opened with /j#code. */
const openedByLink = () => {
  entry.value = readEntry({ pathname: '/j', hash: `#${CODE}` });
  urlInvite.value = CODE;
};

describe('invite link opened by a registered user', () => {
  it('asks first: joinWithInvite is not called until Join is tapped, then the chat opens', async () => {
    openedByLink();
    render(<Shell />);
    const dlg = await screen.findByRole('dialog', { name: en['invite.confirm.title.direct'] });
    expect(stub.previewInvite).toHaveBeenCalledWith(CODE);
    await new Promise((r) => setTimeout(r, 30));
    expect(stub.joinWithInvite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en['common.cancel'] }));
    expect(dlg.textContent).toContain(en['invite.confirm.body.direct']);
    fireEvent.click(screen.getByRole('button', { name: en['invite.confirm.join'] }));
    await waitFor(() => expect(stub.joinWithInvite).toHaveBeenCalledWith(CODE));
    await waitFor(() => expect(entry.value.kind).toBe('none'));
    expect(location.pathname).toBe('/c/chat-1');
    expect(stub.joinWithInvite).toHaveBeenCalledTimes(1);
  });

  it('Cancel and Escape clear the entry and never join', async () => {
    openedByLink();
    render(<Shell />);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: en['common.cancel'] }));
    expect(entry.value.kind).toBe('none');
    expect(urlInvite.value).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    cleanup();

    openedByLink();
    render(<Shell />);
    const dlg = await screen.findByRole('dialog');
    fireEvent.keyDown(dlg, { key: 'Escape' });
    expect(entry.value.kind).toBe('none');
    await new Promise((r) => setTimeout(r, 30));
    expect(stub.joinWithInvite).not.toHaveBeenCalled();
  });

  it('Cancel also forgets the invite secret kept for "Start over"', async () => {
    openedByLink();
    setOpenedWithForTests(entry.value);
    expect(openedWith.value).toBe(CODE);
    render(<Shell />);
    await screen.findByRole('dialog', { name: en['invite.confirm.title.direct'] });
    fireEvent.click(screen.getByRole('button', { name: en['common.cancel'] }));
    await waitFor(() => expect(entry.value.kind).toBe('none'));
    expect(openedWith).toEqual({ kind: 'none', value: '' });
  });

  it('the reload (fragment-less URL) does not prompt and does not join', async () => {
    entry.value = readEntry({ pathname: '/j', hash: '' });
    urlInvite.value = null;
    render(<Shell />);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(stub.previewInvite).not.toHaveBeenCalled();
    expect(stub.joinWithInvite).not.toHaveBeenCalled();
  });

  it('a link that fails the preview shows the usual invite error and clears, without joining', async () => {
    stub.previewInvite.mockRejectedValue(new Error('x'));
    openedByLink();
    render(<Shell />);
    await waitFor(() => expect(entry.value.kind).toBe('none'));
    expect(stub.joinWithInvite).not.toHaveBeenCalled();
  });

  it('a pasted/scanned entry (New chat) is an explicit act and still joins at once', async () => {
    urlInvite.value = null;
    render(<Shell />);
    await act(async () => {
      entry.value = { kind: 'invite', value: CODE };
    });
    await waitFor(() => expect(stub.joinWithInvite).toHaveBeenCalledWith(CODE));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
