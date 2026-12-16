import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async (): Promise<'last-admin' | 'offline' | undefined> => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { loadEraseNote, eraseNote } from '../../app/eraseNote';
import * as state from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { AccountGone, recoveryTarget } from './AccountGone';
import { Unlock } from './Unlock';

beforeEach(() => {
  setDict(en, 'en');
  // the lock screen reads the kind and the wrong-attempt state from the engine
  state.setEngineForTests({ appLockKind: 'passphrase', lockStatus: async () => ({ enabled: true, kind: 'passphrase', failures: 0, nextAllowedAt: 0, eraseAfter10: false, passkey: false }) } as unknown as Engine);
  erase.eraseThisDevice.mockClear();
  erase.deleteAccountAndErase.mockReset();
  erase.deleteAccountAndErase.mockResolvedValue(undefined);
});

describe('AccountGone screen', () => {
  it('says what happened and offers one big button that erases the device', () => {
    state.accountGone.value = 'missing';
    render(<AccountGone />);
    expect(screen.getByText(/This server no longer has your account\. It may have been reset or removed/)).toBeTruthy();
    const btn = screen.getByRole('button', { name: 'Start over' }) as HTMLButtonElement;
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
    expect(erase.eraseThisDevice).toHaveBeenCalledWith({ to: '/' });
    expect(btn.disabled).toBe(true);
  });

  it('disabled/deleted wording', () => {
    state.accountGone.value = 'disabled';
    render(<AccountGone />);
    expect(screen.getByText(/This account was turned off or deleted\. If you did not expect this/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start over' })).toBeTruthy();
  });

  it('keeps a setup / invite link usable across the wipe', () => {
    expect(recoveryTarget({ kind: 'setup', value: 'a b/c' })).toBe('/setup#a%20b%2Fc');
    expect(recoveryTarget({ kind: 'invite', value: 'XYZ' })).toBe('/j#XYZ');
    expect(recoveryTarget({ kind: 'none', value: '' })).toBe('/');
    expect(recoveryTarget({ kind: 'invalid', value: '' })).toBe('/');
    // and it round-trips through readEntry
    const target = new URL(recoveryTarget({ kind: 'setup', value: 'tok en/1' }), 'http://x');
    expect(state.readEntry({ pathname: target.pathname, hash: target.hash })).toEqual({ kind: 'setup', value: 'tok en/1' });
  });
});

describe('Unlock: Forgot passphrase?', () => {
  it('opens a calm panel with Cancel focused; Cancel returns to the form', async () => {
    render(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot passphrase?' }));
    const dlg = screen.getByRole('dialog');
    expect(dlg.textContent).toContain('cannot be recovered');
    expect(dlg.textContent).toContain('contacts keep their own copy');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByLabelText('Passphrase')).toBeTruthy();
    // Escape closes too
    fireEvent.click(screen.getByRole('button', { name: 'Forgot passphrase?' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Sign out and start over" erases the device without touching the server account', () => {
    render(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot passphrase?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and start over' }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
    expect(erase.deleteAccountAndErase).not.toHaveBeenCalled();
  });

  it('"Delete my account" asks the server first; the last admin is told why and nothing is erased', async () => {
    erase.deleteAccountAndErase.mockResolvedValueOnce('last-admin');
    render(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot passphrase?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('last admin'));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('offline: the panel stays, explains, retry works and "Sign out anyway" erases without deleting', async () => {
    erase.deleteAccountAndErase.mockResolvedValue('offline');
    render(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot passphrase?' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Cannot reach the server'));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(erase.deleteAccountAndErase).toHaveBeenCalledTimes(2)); // retry
    const anyway = await screen.findByRole('button', { name: 'Sign out anyway' });
    fireEvent.click(anyway);
    expect(erase.signOutKeepingAccount).toHaveBeenCalledTimes(1);
  });

  it('is translated in all three languages', () => {
    for (const [d, l] of [[ru, 'ru'], [uk, 'uk']] as const) {
      setDict(d, l);
      const { unmount } = render(<Unlock />);
      expect(screen.getByRole('button', { name: d['lock.forgot'] })).toBeTruthy();
      unmount();
    }
  });
});

describe('erase note', () => {
  it('is read once, mapped to a known message, and removed', () => {
    const data = new Map([['erase-note', 'serverKept']]);
    const ss = { getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => void data.delete(k) };
    loadEraseNote(ss);
    expect(eraseNote.value).toBe('acct.serverKept');
    expect(data.size).toBe(0);
    loadEraseNote(ss);
    expect(eraseNote.value).toBeNull();
    data.set('erase-note', '<script>');
    loadEraseNote(ss);
    expect(eraseNote.value).toBeNull();
  });
});
