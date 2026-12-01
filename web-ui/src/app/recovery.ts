import { signal } from '@preact/signals';
import { askLock, lockAsked } from './applock';
import { lsGet, lsSet } from './storage';
import { boot, clearEntry, onboarded } from './state';

/** After a restore: App offers to create a new recovery code once (the used one is gone on the server). null = not offered. */
export const offerRecovery = signal<'code' | 'link' | null>(null);

/** The restore succeeded (engine.restoreWithCode / restoreWithLink resolved): leave the first-run screens like a finished registration. */
export async function restoredDevice(via: 'code' | 'link'): Promise<void> {
  clearEntry('/');
  await onboarded();
  offerRecovery.value = via;
  askLock.value = !lockAsked();
  boot.value = 'ready';
}

/**
 * localStorage marker: a recovery code was created on the server but its owner never confirmed having saved it (or it could not be deleted
 * again). Set BEFORE the PUT, cleared by a confirmed code or a successful delete. While set, the UI never claims the account is recoverable.
 */
export const RECOVERY_UNCONFIRMED_KEY = 'rec-unconfirmed';
export const unconfirmedCode = (): boolean => !!lsGet(RECOVERY_UNCONFIRMED_KEY);
export const setUnconfirmedCode = (on: boolean): void => lsSet(RECOVERY_UNCONFIRMED_KEY, on ? '1' : '');
