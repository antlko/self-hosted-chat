import { beforeEach, describe, expect, it, vi } from 'vitest';

const engine = vi.hoisted(() => ({ logoutAndWipe: vi.fn(async () => undefined), deleteAccount: vi.fn(async (): Promise<string> => 'deleted') }));
vi.mock('./state', () => ({ engine }));

import { ERASE_NOTE_KEY, deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from './erase';

const replace = vi.fn();
beforeEach(() => {
  engine.logoutAndWipe.mockClear();
  engine.deleteAccount.mockReset();
  replace.mockClear();
  sessionStorage.clear();
  vi.stubGlobal('location', { ...location, replace });
});

describe('eraseThisDevice / deleteAccountAndErase', () => {
  it('plain erase ends at "/" and leaves no note', async () => {
    await eraseThisDevice();
    expect(engine.logoutAndWipe).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith('/');
    expect(sessionStorage.getItem(ERASE_NOTE_KEY)).toBeNull();
  });

  it('a setup link survives: the wipe ends at the given target', async () => {
    await eraseThisDevice({ to: '/setup#abc' });
    expect(replace).toHaveBeenCalledWith('/setup#abc');
  });

  it('deleted on the server: erase, no note', async () => {
    engine.deleteAccount.mockResolvedValue('deleted');
    expect(await deleteAccountAndErase()).toBeUndefined();
    expect(engine.logoutAndWipe).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(ERASE_NOTE_KEY)).toBeNull();
  });

  it('offline: nothing is erased (the user can retry or sign out anyway)', async () => {
    engine.deleteAccount.mockResolvedValue('offline');
    expect(await deleteAccountAndErase()).toBe('offline');
    expect(engine.logoutAndWipe).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    engine.deleteAccount.mockResolvedValue('deleted'); // retry works
    expect(await deleteAccountAndErase()).toBeUndefined();
    expect(engine.logoutAndWipe).toHaveBeenCalledTimes(1);
  });

  it('signOutKeepingAccount erases and leaves the "server account kept" note', async () => {
    await signOutKeepingAccount();
    expect(engine.deleteAccount).not.toHaveBeenCalled();
    expect(engine.logoutAndWipe).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(ERASE_NOTE_KEY)).toBe('serverKept');
  });

  it.each(['no-session'])('%s: the device is erased anyway and the first-run screen is told why (note written AFTER the wipe cleared sessionStorage)', async (r) => {
    engine.deleteAccount.mockResolvedValue(r);
    expect(await deleteAccountAndErase()).toBeUndefined();
    expect(engine.logoutAndWipe).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(ERASE_NOTE_KEY)).toBe('serverKept');
    expect(replace).toHaveBeenCalledWith('/');
  });

  it('last-admin: nothing is erased', async () => {
    engine.deleteAccount.mockResolvedValue('last-admin');
    expect(await deleteAccountAndErase()).toBe('last-admin');
    expect(engine.logoutAndWipe).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
