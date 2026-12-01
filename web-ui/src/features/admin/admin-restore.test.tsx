import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Admin } from './Admin';

let posts: string[];
let restoreStatus: number;
beforeEach(() => {
  setDict(en, 'en');
  posts = [];
  restoreStatus = 200;
  setEngineForTests({ me: { userId: 'me', fingerprint: 'ab'.repeat(16) } } as unknown as Engine);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST' && /\/restore$/.test(url)) {
        posts.push(url);
        return restoreStatus === 200
          ? { ok: true, status: 200, text: async () => JSON.stringify({ token: 'TOK_abc-123', expiresAt: '2026-12-01T00:00:00Z' }) }
          : { ok: false, status: restoreStatus, text: async () => '{}' };
      }
      const body = url.includes('registration')
        ? { mode: 'invite' }
        : { users: [{ id: 'me', role: 'admin' }, { id: 'u-1', role: 'user', label: 'Active One' }, { id: 'u-off', role: 'user', label: 'Off One', disabledAt: '2026-01-01' }, { id: 'u-del', role: 'user', label: 'Gone One', deletedAt: '2026-01-02' }] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }),
  );
});
afterEach(cleanup);

const row = (label: string) => screen.getByText(label).closest('li')!;

describe('Admin: restore link', () => {
  it('only for other, live users; a confirm comes first and Cancel issues nothing', async () => {
    render(<Admin />);
    await screen.findByText('Active One');
    expect(within(row('Active One')).getByRole('button', { name: 'Restore link' })).toBeTruthy();
    expect(within(row('Off One')).queryByRole('button', { name: 'Restore link' })).toBeNull(); // the server refuses disabled users
    expect(within(row('Gone One')).queryByRole('button', { name: 'Restore link' })).toBeNull();
    expect(screen.queryAllByRole('button', { name: 'Restore link' })).toHaveLength(1);
    fireEvent.click(within(row('Active One')).getByRole('button', { name: 'Restore link' }));
    expect(screen.getByText(/Whoever opens it first takes over this account/)).toBeTruthy();
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posts).toEqual([]);
    expect(screen.queryByText(/Whoever opens it first/)).toBeNull();
  });

  it('Issue link calls the admin endpoint and shows <origin>/r#token with the in-person note and Copy', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<Admin />);
    await screen.findByText('Active One');
    fireEvent.click(within(row('Active One')).getByRole('button', { name: 'Restore link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Issue link' }));
    const link = `${location.origin}/r#TOK_abc-123`;
    await screen.findByText(link);
    expect(posts).toEqual(['/api/admin/users/u-1/restore']);
    expect(screen.getByText('Give it to the person in person. It works once for 24 hours. Their contacts will see a security warning.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(link)).toBeNull();
  });

  it('a refusal shows a toast-free calm failure and no link', async () => {
    restoreStatus = 409;
    render(<Admin />);
    await screen.findByText('Active One');
    fireEvent.click(within(row('Active One')).getByRole('button', { name: 'Restore link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Issue link' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(screen.queryByText(/\/r#/)).toBeNull();
  });
});
