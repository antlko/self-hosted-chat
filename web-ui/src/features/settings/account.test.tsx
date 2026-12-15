import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async (): Promise<'last-admin' | 'offline' | undefined> => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { Settings } from './Settings';

beforeEach(() => {
  setDict(en, 'en');
  initOverlays();
  erase.eraseThisDevice.mockClear();
  erase.deleteAccountAndErase.mockReset();
  erase.deleteAccountAndErase.mockResolvedValue(undefined);
  setEngineForTests({ me: { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) }, getProfile: async () => ({ name: '' }), getShowPresence: async () => true, listInvites: async () => [], appLockEnabled: false } as unknown as Engine);
});
afterEach(() => {
  overlays.value = [];
  cleanup();
});

const open = () => {
  render(
    <>
      <Settings />
      <OverlayHost />
    </>,
  );
};

describe('Settings: profile card', () => {
  it('shows the fingerprint as a copyable chip with a label, and an Edit background button', async () => {
    const copy = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: copy }, configurable: true });
    open();
    const chip = screen.getByRole('button', { name: 'Copy fingerprint' });
    expect(chip.textContent).toContain('Fingerprint');
    expect(chip.textContent).toContain('abab abab abab abab');
    fireEvent.click(chip);
    await waitFor(() => expect(copy).toHaveBeenCalledWith('ab'.repeat(16)));
    expect(screen.getByRole('button', { name: 'Edit background' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit photo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Colour photo' })).toBeNull(); // folded into the sheet
  });
});

describe('Settings: Account group', () => {
  it('"Sign out of this device" keeps the erase dialog (Cancel is the default) and erases', async () => {
    open();
    expect(screen.getByText('Account')).toBeTruthy();
    expect(screen.queryByText('Erase this device')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' }));
    const dlg = await screen.findByRole('dialog', { name: 'Sign out of this device' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
    expect(dlg.textContent).toContain('Your account stays on the server');
    expect(dlg.querySelector('.dlg')).toBeTruthy(); // the shared dialog look, not the legacy frame
    fireEvent.click(screen.getByRole('button', { name: /^Sign out$/ }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('"Delete account": Cancel is the default; confirming deletes on the server then erases; last admin stays and explains', async () => {
    erase.deleteAccountAndErase.mockResolvedValueOnce('last-admin');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    await screen.findByRole('dialog', { name: 'Delete account' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('last admin'));
    expect(erase.deleteAccountAndErase).toHaveBeenCalledTimes(1);
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(erase.deleteAccountAndErase).toHaveBeenCalledTimes(2));
  });

  it('Delete account while offline: dialog stays, explains, offers "Sign out anyway"', async () => {
    erase.deleteAccountAndErase.mockResolvedValueOnce('offline');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
    await screen.findByRole('dialog', { name: 'Delete account' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Cannot reach the server'));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    expect(erase.signOutKeepingAccount).toHaveBeenCalledTimes(1);
  });
});
