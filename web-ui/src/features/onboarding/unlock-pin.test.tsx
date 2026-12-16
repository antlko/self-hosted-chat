import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async () => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { formatWait, lockFailure } from '../../app/applock';
import { boot, setEngineForTests } from '../../app/state';
import { type Engine, EngineError, type LockKind } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { Unlock } from './Unlock';

interface Status {
  failures: number;
  nextAllowedAt: number;
  eraseAfter10: boolean;
}
let status: Status;
let kind: LockKind;
let unlockImpl: (s: string) => Promise<void>;
const unlockSpy = vi.fn((s: string) => unlockImpl(s));

beforeEach(() => {
  setDict(en, 'en');
  kind = 'pin';
  status = { failures: 0, nextAllowedAt: 0, eraseAfter10: false };
  unlockImpl = async () => undefined;
  unlockSpy.mockClear();
  erase.eraseThisDevice.mockClear();
  boot.value = 'locked';
  setEngineForTests({
    get appLockKind() {
      return kind;
    },
    lockStatus: async () => ({ enabled: true, kind, passkey: false, ...status }),
    unlock: unlockSpy,
    listChats: () => [],
    sessionState: 'locked',
  } as unknown as Engine);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const tap = (digits: string) => {
  for (const d of digits) fireEvent.click(screen.getByRole('button', { name: d }));
};
const wrongErr = (data: Record<string, unknown>) => new EngineError('WRONG_PASSPHRASE', 'x', data);

describe('Unlock with a PIN', () => {
  it('shows the pad (not the password field) and unlocks at the 6th digit', async () => {
    render(<Unlock />);
    expect(screen.getByText('Enter your PIN')).toBeTruthy();
    expect(screen.queryByLabelText('Passphrase')).toBeNull();
    tap('48291');
    expect(unlockSpy).not.toHaveBeenCalled();
    tap('5');
    await waitFor(() => expect(boot.value).toBe('ready'));
    expect(unlockSpy).toHaveBeenCalledWith('482915');
  });

  it('a wrong PIN says so and clears the pad', async () => {
    unlockImpl = async () => {
      throw wrongErr({ failures: 1, nextAllowedAt: 0, erase: false });
    };
    const { container } = render(<Unlock />);
    tap('111999');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Wrong PIN'));
    expect(container.querySelectorAll('.pin-dot.on').length).toBe(0);
    expect(boot.value).toBe('locked');
  });

  it('a stored wait shows a countdown, blocks the pad, and survives a reload (fresh mount, same state)', async () => {
    status = { failures: 5, nextAllowedAt: Date.now() + 29_000, eraseAfter10: false };
    const first = render(<Unlock />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Try again in 0:(28|29)\./));
    for (const b of screen.getAllByRole('button', { name: /^[0-9]$/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
    first.unmount(); // "reload"
    render(<Unlock />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Try again in 0:(28|29)\./));
    expect(unlockSpy).not.toHaveBeenCalled();
  });

  it('the countdown ticks down and the pad comes back at zero', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    status = { failures: 5, nextAllowedAt: Date.now() + 2_000, eraseAfter10: false };
    render(<Unlock />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('status').textContent).toContain('0:02');
    await act(async () => {
      vi.advanceTimersByTime(2_600);
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByRole('button', { name: '5' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a throttled refusal from the engine starts the countdown', async () => {
    unlockImpl = async () => {
      throw new EngineError('LOCK_THROTTLED', 'x', { until: Date.now() + 60_000, failures: 6 });
    };
    render(<Unlock />);
    tap('111999');
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Try again in (0:59|1:00)/));
  });

  it('"Forgot PIN?" has PIN wording and the same two ways out', () => {
    render(<Unlock />);
    fireEvent.click(screen.getByRole('button', { name: 'Forgot PIN?' }));
    const dlg = screen.getByRole('dialog');
    expect(dlg.textContent).toContain('Forgot your PIN?');
    expect(dlg.textContent).toContain('The PIN cannot be recovered');
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and start over' }));
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('with "erase after 10" on, the calm line counts the attempts left', async () => {
    status = { failures: 8, nextAllowedAt: 0, eraseAfter10: true };
    render(<Unlock />);
    await waitFor(() => expect(screen.getByText('Attempts left before this device is erased: 2')).toBeTruthy());
  });

  it('a passphrase lock keeps the password field and gets the same throttle', async () => {
    kind = 'passphrase';
    status = { failures: 5, nextAllowedAt: Date.now() + 30_000, eraseAfter10: false };
    render(<Unlock />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Try again in 0:(29|30)/));
    expect((screen.getByLabelText('Passphrase') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Unlock' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is translated: pad title, wrong PIN and the forgot button in ru and uk', async () => {
    for (const [d, l] of [[ru, 'ru'], [uk, 'uk']] as const) {
      setDict(d, l);
      unlockImpl = async () => {
        throw wrongErr({ failures: 1, nextAllowedAt: 0, erase: false });
      };
      const { unmount } = render(<Unlock />);
      expect(screen.getByText(d['pin.enter']!)).toBeTruthy();
      expect(screen.getByRole('button', { name: d['lock.forgot.pin']! })).toBeTruthy();
      tap('111999');
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(d['pin.wrong']));
      unmount();
    }
  });
});

describe('lockFailure / erase after 10', () => {
  it('the erase flow starts only when the engine says the 10th wrong attempt happened with the setting on', () => {
    for (let n = 1; n <= 9; n++) lockFailure(wrongErr({ failures: n, nextAllowedAt: 0, erase: false }));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
    expect(lockFailure(wrongErr({ failures: 10, nextAllowedAt: 0, erase: true }))).toMatchObject({ kind: 'wrong', failures: 10 });
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });
  it('a throttled refusal never erases; other errors are not lock failures', () => {
    expect(lockFailure(new EngineError('LOCK_THROTTLED', 'x', { until: 5, failures: 10, erase: true }))).toMatchObject({ kind: 'throttled', until: 5 });
    expect(lockFailure(new EngineError('OFFLINE'))).toBeNull();
    expect(lockFailure(new Error('x'))).toBeNull();
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
  });
  it('the 10th wrong PIN on the lock screen erases the device', async () => {
    unlockImpl = async () => {
      throw wrongErr({ failures: 10, nextAllowedAt: 0, erase: true });
    };
    render(<Unlock />);
    tap('111999');
    await waitFor(() => expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1));
  });
  it('formats waits as m:ss and h:mm:ss', () => {
    expect([29_000, 61_000, 3_600_000, 3_725_000, 0, -5].map(formatWait)).toEqual(['0:29', '1:01', '1:00:00', '1:02:05', '0:00', '0:00']);
  });
});
