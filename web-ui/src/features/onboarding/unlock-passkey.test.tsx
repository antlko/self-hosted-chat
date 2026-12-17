import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async () => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { boot, setEngineForTests } from '../../app/state';
import { type Engine, EngineError, type LockKind } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { Unlock } from './Unlock';

let kind: LockKind;
let passkey: boolean;
let nextAllowedAt: number;
let pkImpl: () => Promise<void>;
const pkSpy = vi.fn(() => pkImpl());
const unlockSpy = vi.fn(async () => undefined);
const startSpy = vi.fn(async () => undefined);
let sessionState: 'locked' | 'ready';

beforeEach(() => {
  setDict(en, 'en');
  kind = 'pin';
  passkey = true;
  nextAllowedAt = 0;
  pkImpl = async () => undefined;
  pkSpy.mockClear();
  unlockSpy.mockClear();
  startSpy.mockClear();
  sessionState = 'locked';
  boot.value = 'locked';
  setEngineForTests({
    get appLockKind() {
      return kind;
    },
    lockStatus: async () => ({ enabled: true, kind, failures: 0, nextAllowedAt, eraseAfter10: false, passkey }),
    unlock: unlockSpy,
    unlockWithPasskey: pkSpy,
    start: startSpy,
    tabState: 'active',
    accountGone: null,
    appLockEnabled: true,
    listChats: () => [],
    get sessionState() {
      return sessionState;
    },
  } as unknown as Engine);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const btn = () => screen.queryByRole('button', { name: 'Unlock with passkey' });

describe('Unlock with a passkey', () => {
  it('shows the button above the PIN pad and prompts once on mount; success unlocks', async () => {
    render(<Unlock />);
    await waitFor(() => expect(btn()).toBeTruthy());
    await waitFor(() => expect(pkSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(boot.value).toBe('ready'));
    expect(screen.getByRole('button', { name: '1' })).toBeTruthy(); // the pad stays
  });

  it('a passkey unlock STARTS the engine (sync, WebSocket, presence, outbox), exactly like a PIN unlock', async () => {
    pkImpl = async () => {
      sessionState = 'ready';
    };
    render(<Unlock />);
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    expect(boot.value).toBe('ready');
  });

  it('a refused auto-prompt is silent and leaves the button, which retries on a tap', async () => {
    pkImpl = async () => {
      throw new EngineError('PASSKEY_FAILED', 'x');
    };
    render(<Unlock />);
    await waitFor(() => expect(pkSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(boot.value).toBe('locked');
    pkImpl = async () => undefined;
    fireEvent.click(btn()!);
    await waitFor(() => expect(boot.value).toBe('ready'));
    expect(pkSpy).toHaveBeenCalledTimes(2);
  });

  it('cancel by tap shows nothing; failure by tap shows the PIN fallback line', async () => {
    pkImpl = async () => {
      throw new EngineError('PASSKEY_CANCELLED', 'x');
    };
    render(<Unlock />);
    await waitFor(() => expect(pkSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(btn()!);
    await waitFor(() => expect(pkSpy).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
    pkImpl = async () => {
      throw new EngineError('PASSKEY_FAILED', 'x');
    };
    fireEvent.click(btn()!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Passkey did not work, use your PIN or passphrase'));
  });

  it('is absent without a passkey and nothing is prompted', async () => {
    passkey = false;
    render(<Unlock />);
    await act(async () => undefined);
    expect(btn()).toBeNull();
    expect(pkSpy).not.toHaveBeenCalled();
  });

  it('stays available during a throttle countdown while the pad is locked', async () => {
    nextAllowedAt = Date.now() + 60_000;
    pkImpl = async () => {
      throw new EngineError('PASSKEY_CANCELLED', 'x');
    };
    render(<Unlock />);
    await waitFor(() => expect(btn()).toBeTruthy());
    await waitFor(() => expect(pkSpy).toHaveBeenCalledTimes(1));
    expect((btn() as HTMLButtonElement).disabled).toBe(false);
    pkImpl = async () => undefined;
    fireEvent.click(btn()!);
    await waitFor(() => expect(boot.value).toBe('ready'));
    expect(unlockSpy).not.toHaveBeenCalled();
  });

  it('works above the passphrase field too', async () => {
    kind = 'passphrase';
    pkImpl = async () => {
      throw new EngineError('PASSKEY_CANCELLED', 'x');
    };
    render(<Unlock />);
    await waitFor(() => expect(btn()).toBeTruthy());
    expect(screen.getByLabelText('Passphrase')).toBeTruthy();
  });
});
