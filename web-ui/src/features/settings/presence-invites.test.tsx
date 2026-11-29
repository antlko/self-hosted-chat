import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import type { ChatSummary, Engine, InviteLinkView } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { ActiveInvites } from './ActiveInvites';
import { PresenceToggle } from './PresenceToggle';

const inv = (id: string, o: Partial<InviteLinkView> = {}): InviteLinkView => ({ id, kind: 'chat', chatId: 'c1', createdAt: Date.UTC(2026, 0, 1), expiresAt: Date.UTC(2026, 1, 3, 12), maxUses: 1, uses: 0, code: null, ...o });

const group = (chatId: string, title: string): ChatSummary => ({ chatId, kind: 'group', state: 'active', name: title, title, role: 'admin', unread: 0, lastActivityTs: 1, lastMessage: null, members: [], waitingForJoin: false, blockedBy: [], syncStalled: false, draft: '', archived: false });

function engineWith(over: Record<string, unknown>) {
  setEngineForTests({ me: { userId: 'u', deviceId: 'd', role: 'admin', fingerprint: 'ab'.repeat(16) }, ...over } as unknown as Engine);
}

beforeEach(() => {
  setDict(en, 'en');
  initOverlays();
  history.replaceState({ depth: 0 }, '', '/'); // a previous test's overlay entry must not leak into this one
  chats.value = [group('c1', 'Family')];
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } }); // no Web Share
});
afterEach(() => {
  overlays.value = [];
  cleanup();
  vi.unstubAllGlobals();
});

describe('Settings: presence toggle', () => {
  it('shows the current value with the plain sentence and calls setShowPresence on tap', async () => {
    const setShowPresence = vi.fn().mockResolvedValue(undefined);
    engineWith({ getShowPresence: async () => true, setShowPresence });
    render(<PresenceToggle />);
    const sw = await screen.findByRole('switch', { name: 'Show when I was online' });
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByText('If you turn this off, you will not see when others were online either.')).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
    expect(setShowPresence).toHaveBeenCalledWith(false);
    fireEvent.click(sw);
    await waitFor(() => expect(setShowPresence).toHaveBeenLastCalledWith(true));
  });

  it('a failed save keeps the old value', async () => {
    engineWith({ getShowPresence: async () => true, setShowPresence: vi.fn().mockRejectedValue(new Error('x')) });
    render(<PresenceToggle />);
    const sw = await screen.findByRole('switch');
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(sw);
    await waitFor(() => expect(sw.hasAttribute('disabled')).toBe(false));
    expect(sw.getAttribute('aria-checked')).toBe('true');
  });
});

describe('Settings: Active invite links', () => {
  it('is hidden when there are no invites', async () => {
    const listInvites = vi.fn().mockResolvedValue([]);
    engineWith({ listInvites });
    const { container } = render(<ActiveInvites />);
    await waitFor(() => expect(listInvites).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('lists what each link is, until when and how often it was used; Copy only when the link is stored', async () => {
    engineWith({ listInvites: vi.fn().mockResolvedValue([inv('a', { code: 'CODE-A' }), inv('b', { kind: 'registration', chatId: null, maxUses: 3, uses: 1 }), inv('c', { chatId: 'gone' })]) });
    render(<ActiveInvites />);
    expect(await screen.findByText('Active invite links')).toBeTruthy();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain('Family');
    expect(rows[0]!.textContent).toContain('valid until 3 February 2026');
    expect(rows[0]!.textContent).toContain('used 0 of 1');
    expect(rows[1]!.textContent).toContain('Registration link');
    expect(rows[1]!.textContent).toContain('used 1 of 3');
    expect(rows[2]!.textContent).toContain('New chat'); // chat no longer known locally: a plain fallback
    expect(within(rows[0]!).getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(within(rows[0]!).queryByRole('button', { name: 'Share' })).toBeNull(); // no Web Share here
    expect(within(rows[1]!).queryByRole('button', { name: 'Copy' })).toBeNull(); // link not stored
    expect(within(rows[2]!.closest('ul')!).getAllByRole('button', { name: 'Copy' })).toHaveLength(1);
    for (const r of rows) expect(within(r).getByRole('button', { name: 'Delete' })).toBeTruthy();
    // Copy puts the full link on the clipboard
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(`${location.origin}/j#CODE-A`));
  });

  it('Share appears where the Web Share API exists', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() }, share: vi.fn() });
    engineWith({ listInvites: vi.fn().mockResolvedValue([inv('a', { code: 'X' })]) });
    render(<ActiveInvites />);
    expect(await screen.findByRole('button', { name: 'Share' })).toBeTruthy();
  });

  it('Delete asks first (Cancel focused), Cancel changes nothing, confirming deletes and reloads', async () => {
    const revokeInvite = vi.fn().mockResolvedValue(undefined);
    const listInvites = vi.fn().mockResolvedValueOnce([inv('a', { code: 'X' })]).mockResolvedValue([]);
    engineWith({ listInvites, revokeInvite });
    render(
      <>
        <ActiveInvites />
        <OverlayHost />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByText('Delete this link?')).toBeTruthy();
    expect(within(dlg).getByText('People who have not used it yet will not be able to join with it.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(dlg).getByRole('button', { name: 'Cancel' })));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(revokeInvite).not.toHaveBeenCalled();
    expect(screen.getByText('Family')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dlg2 = await screen.findByRole('dialog');
    fireEvent.click(within(dlg2).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(revokeInvite).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(screen.queryByText('Active invite links')).toBeNull()); // empty -> section hidden
    expect(listInvites).toHaveBeenCalledTimes(2); // on open and after deleting
  });

  it('a failed delete keeps the row', async () => {
    const revokeInvite = vi.fn().mockRejectedValue(new Error('offline'));
    engineWith({ listInvites: vi.fn().mockResolvedValue([inv('a')]), revokeInvite });
    render(
      <>
        <ActiveInvites />
        <OverlayHost />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dlg = await screen.findByRole('dialog');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(revokeInvite).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('Family')).toBeTruthy();
  });
});
