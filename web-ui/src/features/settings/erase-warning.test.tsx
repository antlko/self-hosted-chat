import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async () => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { setEngineForTests } from '../../app/state';
import type { Engine } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { OverlayHost, initOverlays, overlays } from '../../ui/overlays';
import { Settings } from './Settings';

let has = false;
let statusFails = false;
let pending: Promise<void> | undefined;
const createRecovery = vi.fn(async () => {
  has = true;
  return { code: '0CA2 ADJ7 B1MQ N2WW NPZC ZR7H 0A6X 5XCC' };
});
beforeEach(() => {
  setDict(en, 'en');
  initOverlays();
  has = false;
  statusFails = false;
  pending = undefined;
  localStorage.clear();
  erase.eraseThisDevice.mockClear();
  createRecovery.mockClear();
  setEngineForTests({
    me: { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) },
    getProfile: async () => ({ name: '' }),
    getShowPresence: async () => true,
    listInvites: async () => [],
    appLockEnabled: false,
    recoveryStatus: async () => {
      if (pending) await pending;
      if (statusFails) throw new Error('offline');
      return has ? { exists: true, createdAt: 1 } : { exists: false };
    },
    createRecovery,
    deleteRecovery: async () => undefined,
  } as unknown as Engine);
});
afterEach(() => {
  overlays.value = [];
  cleanup();
});

const openDialog = async () => {
  render(
    <>
      <Settings />
      <OverlayHost />
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Sign out of this device' }));
  return screen.findByRole('dialog', { name: 'Sign out of this device' });
};

describe('sign out of this device: warning before erasing', () => {
  it('no recovery code: warns, offers Create recovery code and Erase anyway (one confirm, not two)', async () => {
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.textContent).toContain('Without a recovery code you will not be able to enter this account again.'));
    expect(screen.getByRole('button', { name: 'Create recovery code' })).toBeTruthy();
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Erase anyway' }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1); // erasing is one extra confirm, no more
  });

  it('with a recovery code: says it can be restored (history will not return), no Create button, plain Sign out', async () => {
    has = true;
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.textContent).toContain('You can restore the account with your recovery code. Old messages will not come back.'));
    expect(screen.queryByRole('button', { name: 'Create recovery code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erase anyway' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Sign out$/ }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('cannot tell (offline): a neutral warning, never blocks signing out', async () => {
    statusFails = true;
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.textContent).toContain('If you have no recovery code'));
    expect(screen.queryByRole('button', { name: 'Create recovery code' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Sign out$/ }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('Create recovery code runs the show-once flow inside the dialog, then the dialog says a code exists', async () => {
    await openDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Create recovery code' }));
    await screen.findByText('Your recovery code');
    expect(createRecovery).toHaveBeenCalledTimes(1);
    fireEvent.input(screen.getByLabelText(/type the last group/i), { target: { value: '5XCC' } });
    fireEvent.click(screen.getByRole('button', { name: 'I saved the code' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Sign out of this device' }).textContent).toContain('You can restore the account with your recovery code'));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
  });

  it('Cancel stays the default focus', async () => {
    await openDialog();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
  });

  it('the erase button waits until the recovery status is known (a fast tap cannot skip the warning)', async () => {
    let release!: () => void;
    pending = new Promise<void>((r) => (release = r));
    const dlg = await openDialog();
    const btn = screen.getByRole('button', { name: /^Sign out$/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(btn);
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(dlg.textContent).toContain('Without a recovery code'));
    expect((screen.getByRole('button', { name: 'Erase anyway' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a code that was never confirmed is not claimed: the dialog uses the "no recovery code" wording', async () => {
    has = true;
    localStorage.setItem('rec-unconfirmed', '1');
    const dlg = await openDialog();
    await waitFor(() => expect(dlg.textContent).toContain('Without a recovery code you will not be able to enter this account again.'));
    expect(dlg.textContent).not.toContain('You can restore the account');
    expect(screen.getByRole('button', { name: 'Create recovery code' })).toBeTruthy();
  });
});
