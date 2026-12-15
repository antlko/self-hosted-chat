import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chats, setEngineForTests } from '../../app/state';
import { parse } from '../../app/router';
import type { ChatInviteView, ChatSummary, Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, overlays } from '../../ui/overlays';
import { InviteManager } from './InviteManager';
import { InviteManagerEntry, inviteManagerPath } from './InviteManagerEntry';
import { iv } from './inviteStrings';

const inv = (id: string, status: ChatInviteView['status'], o: Partial<ChatInviteView> = {}): ChatInviteView => ({
  id, createdBy: 'u1', createdAt: 1_700_000_000_000, expiresAt: 1_702_000_000_000, maxUses: 1, uses: 0, revokedAt: null, status, code: null, ...o,
});
let list: ChatInviteView[] = [];
const listChatInvites = vi.fn(async () => list);
const revokeInvite = vi.fn(async () => undefined);
const purgeInvite = vi.fn(async () => undefined);
const createInvite = vi.fn(async () => ({ code: 'new', inviteId: 'n', expiresAt: 1 }));
const mk = (role: 'admin' | 'member', kind: 'group' | 'direct' = 'group'): ChatSummary =>
  ({ chatId: 'c', kind, state: 'active', title: 'G', role, members: [{ userId: 'u1', name: 'Me', self: true, left: false }], waitingForJoin: false, blockedBy: [] }) as unknown as ChatSummary;

beforeEach(() => {
  setDict(en, 'en');
  vi.clearAllMocks();
  list = [];
  chats.value = [mk('admin')];
  setEngineForTests({ listChatInvites, revokeInvite, purgeInvite, createInvite } as unknown as Engine);
});
afterEach(() => {
  cleanup();
  overlays.value = [];
});

describe('invite manager', () => {
  it('lists statuses; copy only where the code is known; active ones deactivate, dead ones delete', async () => {
    list = [inv('a', 'active', { code: 'CODE' }), inv('b', 'active'), inv('c', 'revoked'), inv('d', 'expired'), inv('e', 'exhausted', { uses: 1 })];
    const { container } = render(<InviteManager chatId="c" />);
    await waitFor(() => expect(container.querySelectorAll('.im-row')).toHaveLength(5));
    const row = (id: string) => container.querySelector<HTMLElement>(`.im-row[data-id="${id}"]`)!;
    expect(row('a').querySelector('.invite-actions')!.getAttribute('data-link')).toContain('/j#CODE');
    expect(row('b').querySelector('.invite-actions')).toBeNull();
    expect(row('b').textContent).toContain(iv('noLink'));
    expect(row('a').querySelector('[data-act="deactivate"]')).toBeTruthy();
    expect(row('a').querySelector('[data-act="delete"]')).toBeNull();
    for (const id of ['c', 'd', 'e']) {
      expect(row(id).querySelector('[data-act="delete"]')).toBeTruthy();
      expect(row(id).querySelector('.invite-actions')).toBeNull();
    }
    expect(['Active', 'Deactivated', 'Expired', 'Used up']).toEqual(expect.arrayContaining([...new Set([...container.querySelectorAll('.im-status')].map((x) => x.textContent))]));
    expect(row('e').textContent).toContain('1 of 1 used');
  });

  it('Deactivate asks first, then revokes and reloads', async () => {
    list = [inv('a', 'active'), inv('c', 'revoked')];
    const { container } = render(
      <>
        <InviteManager chatId="c" />
        <OverlayHost />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('.im-row')).toHaveLength(2));
    fireEvent.click(container.querySelector('[data-act="deactivate"]')!);
    expect(revokeInvite).not.toHaveBeenCalled();
    fireEvent.click(await waitFor(() => { const b = document.querySelector<HTMLElement>('.dlg .dlg-act[data-tone="danger"]'); expect(b).toBeTruthy(); return b!; }));
    await waitFor(() => expect(revokeInvite).toHaveBeenCalledWith('a'));
    await waitFor(() => expect(listChatInvites).toHaveBeenCalledTimes(2));
  });

  it('Delete (dead invite) asks first, then purges', async () => {
    list = [inv('c', 'revoked')];
    const { container } = render(
      <>
        <InviteManager chatId="c" />
        <OverlayHost />
      </>,
    );
    await waitFor(() => expect(container.querySelectorAll('.im-row')).toHaveLength(1));
    fireEvent.click(container.querySelector('[data-act="delete"]')!);
    expect(purgeInvite).not.toHaveBeenCalled();
    fireEvent.click(await waitFor(() => { const b = document.querySelector<HTMLElement>('.dlg .dlg-act[data-tone="danger"]'); expect(b).toBeTruthy(); return b!; }));
    await waitFor(() => expect(purgeInvite).toHaveBeenCalledWith('c'));
  });

  it('creates a new invite and reloads; failure to load shows a retry', async () => {
    const { container } = render(<InviteManager chatId="c" />);
    await waitFor(() => expect(container.querySelector('.im-empty')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: iv('create') }));
    await waitFor(() => expect(createInvite).toHaveBeenCalledWith('c'));
    await waitFor(() => expect(listChatInvites).toHaveBeenCalledTimes(2));
    listChatInvites.mockRejectedValueOnce(new Error('x'));
    fireEvent.click(screen.getByRole('button', { name: iv('create') }));
    await waitFor(() => expect(container.querySelector('[role="alert"]')).toBeTruthy());
  });

  it('a plain member never loads or sees the list', () => {
    chats.value = [mk('member')];
    const { container } = render(<InviteManager chatId="c" />);
    expect(listChatInvites).not.toHaveBeenCalled();
    expect(container.querySelector('.im-note')!.textContent).toBe(iv('notAdmin'));
  });
});

describe('entry row and route', () => {
  it('shown only to admins of groups; the route parses', () => {
    const { container, rerender } = render(<InviteManagerEntry chatId="c" />);
    expect(container.querySelector('[data-testid="invite-manager-entry"]')).toBeTruthy();
    chats.value = [mk('member')];
    rerender(<InviteManagerEntry chatId="c" />);
    expect(container.querySelector('[data-testid="invite-manager-entry"]')).toBeNull();
    chats.value = [mk('admin', 'direct')];
    rerender(<InviteManagerEntry chatId="c" />);
    expect(container.querySelector('[data-testid="invite-manager-entry"]')).toBeNull();
    expect(parse(inviteManagerPath('a b'))).toEqual({ name: 'invites', chatId: 'a b' });
  });
});
