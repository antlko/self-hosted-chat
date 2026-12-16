import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async () => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { appLock, setEngineForTests } from '../../app/state';
import { type Engine, EngineError, type LockKind, pinProblem } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { AskLock } from '../onboarding/AskLock';
import { askLock } from '../../app/applock';
import { Settings } from './Settings';

/** Mirrors the Session's contract (kind validation, verify-before-change, throttle errors) without any crypto. */
class FakeLock {
  kind: LockKind | undefined;
  secret = '';
  eraseOn = false;
  wrongLeft = 0; // how many wrong attempts the fake still answers as plain wrong
  throttledUntil = 0;
  calls: string[] = [];
  me = { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) };
  get appLockEnabled() {
    return !!this.kind;
  }
  get appLockKind() {
    return this.kind;
  }
  getProfile = async () => ({ name: '' });
  getShowPresence = async () => true;
  listInvites = async () => [];
  lockStatus = async () => ({ enabled: !!this.kind, kind: this.kind ?? 'passphrase', failures: 0, nextAllowedAt: 0, eraseAfter10: this.eraseOn, passkey: false });
  setEraseAfterFailures = async (on: boolean) => void (this.eraseOn = on);
  lock = vi.fn(async () => undefined);
  private check(s: string) {
    if (this.throttledUntil) throw new EngineError('LOCK_THROTTLED', 'x', { until: this.throttledUntil, failures: 5 });
    if (s !== this.secret) throw new EngineError('WRONG_PASSPHRASE', 'x', { failures: 1, nextAllowedAt: 0, erase: false });
  }
  private checkNew(s: string, kind: LockKind) {
    const p = kind === 'pin' ? pinProblem(s) : null;
    if (p) throw new EngineError('BAD_ARGUMENT', 'pin', { reason: p });
  }
  async enableAppLock(s: string, o: { kind?: LockKind } = {}) {
    this.calls.push(`enable:${o.kind ?? 'passphrase'}:${s}`);
    this.checkNew(s, o.kind ?? 'passphrase');
    this.kind = o.kind ?? 'passphrase';
    this.secret = s;
  }
  async verifyAppLock(s: string) {
    this.calls.push(`verify:${s}`);
    this.check(s);
  }
  async changeAppLock(old: string, s: string, kind: LockKind) {
    this.calls.push(`change:${old}:${s}:${kind}`);
    this.check(old);
    this.checkNew(s, kind);
    this.kind = kind;
    this.secret = s;
  }
  async disableAppLock(s: string) {
    this.calls.push(`off:${s}`);
    this.check(s);
    this.kind = undefined;
    this.secret = '';
  }
}

let fake: FakeLock;
beforeEach(() => {
  setDict(en, 'en');
  fake = new FakeLock();
  setEngineForTests(fake as unknown as Engine);
  appLock.value = { enabled: false };
  askLock.value = false;
  localStorage.clear();
});
afterEach(cleanup);

const tap = (digits: string) => {
  for (const d of digits) fireEvent.click(screen.getByRole('button', { name: d }));
};
const btn = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const alert = () => screen.getByRole('alert').textContent;
const applyEnabled = () => (appLock.value = { enabled: fake.appLockEnabled });

describe('Settings: app lock with a PIN', () => {
  it('with no lock: Set PIN and Set passphrase side by side, with the honest PIN hint', () => {
    render(<Settings />);
    expect(screen.getByRole('button', { name: 'Set PIN' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set passphrase' })).toBeTruthy();
    expect(screen.getByText('A PIN protects the app on this device. For stronger protection use a passphrase.')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Erase this device after 10/ })).toBeNull();
  });

  it('set PIN: a trivial PIN is refused with the hint, a mismatch restarts, a good PIN is saved as kind pin', async () => {
    render(<Settings />);
    btn('Set PIN');
    expect(screen.getByText('Choose a 6-digit PIN')).toBeTruthy();
    tap('123456');
    await waitFor(() => expect(alert()).toBe('That PIN is too easy to guess. Choose another one.'));
    expect(screen.getByText('Choose a 6-digit PIN')).toBeTruthy(); // still the first step
    tap('482915');
    await waitFor(() => expect(screen.getByText('Enter the PIN again')).toBeTruthy());
    tap('482916');
    await waitFor(() => expect(alert()).toBe('The PINs did not match. Try again.'));
    expect(screen.getByText('Choose a 6-digit PIN')).toBeTruthy(); // restarted
    expect(fake.calls).toEqual([]);
    tap('482915');
    await waitFor(() => screen.getByText('Enter the PIN again'));
    tap('482915');
    await waitFor(() => expect(fake.calls).toEqual(['enable:pin:482915']));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Lock now' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Change PIN' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Switch to passphrase' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set PIN' })).toBeNull();
  });

  it('Set passphrase still works as before (placeholder "New passphrase", Save)', async () => {
    render(<Settings />);
    btn('Set passphrase');
    fireEvent.input(screen.getByPlaceholderText('New passphrase'), { target: { value: 'correct horse' } });
    btn('Save');
    await waitFor(() => expect(fake.calls).toEqual(['enable:passphrase:correct horse']));
    await waitFor(() => screen.getByRole('button', { name: 'Lock now' }));
    expect(screen.getByRole('button', { name: 'Change passphrase' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Switch to PIN' })).toBeTruthy();
  });

  describe('with a PIN set', () => {
    beforeEach(() => {
      fake.kind = 'pin';
      fake.secret = '482915';
      applyEnabled();
    });

    it('Change PIN: the current PIN is verified first (wrong one stops there), then the new one is entered twice', async () => {
      render(<Settings />);
      btn('Change PIN');
      expect(screen.getByText('Enter your current PIN')).toBeTruthy();
      tap('111999');
      await waitFor(() => expect(alert()).toBe('Wrong PIN'));
      expect(fake.calls).toEqual(['verify:111999']);
      tap('482915');
      await waitFor(() => screen.getByText('Choose a 6-digit PIN'));
      tap('918273');
      await waitFor(() => screen.getByText('Enter the PIN again'));
      tap('918273');
      await waitFor(() => expect(fake.calls.at(-1)).toBe('change:482915:918273:pin'));
      await waitFor(() => screen.getByRole('button', { name: 'Change PIN' }));
      expect(fake.secret).toBe('918273');
    });

    it('Switch to passphrase: verify the PIN, then a new passphrase', async () => {
      render(<Settings />);
      btn('Switch to passphrase');
      tap('482915');
      const input = await screen.findByPlaceholderText('New passphrase');
      fireEvent.input(input, { target: { value: 'a long phrase' } });
      btn('Save');
      await waitFor(() => expect(fake.calls.at(-1)).toBe('change:482915:a long phrase:passphrase'));
      await waitFor(() => screen.getByRole('button', { name: 'Switch to PIN' }));
      expect(fake.kind).toBe('passphrase');
    });

    it('Turn off: asks for the PIN, a wrong one keeps the lock, the right one removes it', async () => {
      render(<Settings />);
      btn('Turn off');
      tap('000111');
      await waitFor(() => expect(alert()).toBe('Wrong PIN'));
      expect(fake.kind).toBe('pin');
      tap('482915');
      await waitFor(() => screen.getByRole('button', { name: 'Set PIN' }));
      expect(fake.kind).toBeUndefined();
    });

    it('a throttled answer says how long to wait', async () => {
      fake.throttledUntil = Date.now() + 90_000;
      render(<Settings />);
      btn('Turn off');
      tap('482915');
      await waitFor(() => expect(alert()).toMatch(/Too many wrong attempts\. Try again in 1:(29|30)\./));
      expect(fake.kind).toBe('pin');
    });

    it('Cancel leaves everything as it was', () => {
      render(<Settings />);
      btn('Switch to passphrase');
      btn('Cancel');
      expect(screen.getByRole('button', { name: 'Lock now' })).toBeTruthy();
      expect(fake.calls).toEqual([]);
    });

    it('the erase-after-10 toggle is off by default, carries its warning, and flips the engine setting', async () => {
      render(<Settings />);
      const sw = await screen.findByRole('switch', { name: 'Erase this device after 10 wrong attempts' });
      await waitFor(() => expect((sw as HTMLButtonElement).disabled).toBe(false));
      expect(sw.getAttribute('aria-checked')).toBe('false');
      expect(document.getElementById(sw.getAttribute('aria-describedby')!)!.textContent).toContain('erased for good');
      fireEvent.click(sw);
      await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
      expect(fake.eraseOn).toBe(true);
      fireEvent.click(sw);
      await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('false'));
      expect(fake.eraseOn).toBe(false);
    });

    it('Lock now calls the engine', () => {
      render(<Settings />);
      btn('Lock now');
      expect(fake.lock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('onboarding step "Protect this app"', () => {
  const app = () => render(<AskLock><p>the app</p></AskLock>);
  it('is invisible unless it was asked for', () => {
    app();
    expect(screen.getByText('the app')).toBeTruthy();
  });
  it('"Not now" ends it without touching the lock', () => {
    askLock.value = true;
    app();
    expect(screen.getByText('Protect this app')).toBeTruthy();
    btn('Not now');
    expect(screen.getByText('the app')).toBeTruthy();
    expect(fake.calls).toEqual([]);
    expect(askLock.value).toBe(false);
  });
  it('Set PIN: choose twice, then the app shows and the lock is a PIN', async () => {
    askLock.value = true;
    app();
    btn('Set PIN');
    tap('482915');
    await waitFor(() => screen.getByText('Enter the PIN again'));
    tap('482915');
    await waitFor(() => expect(screen.getByText('the app')).toBeTruthy());
    expect(fake.calls).toEqual(['enable:pin:482915']);
    expect(appLock.value.enabled).toBe(true);
  });
  it('Set passphrase works too, and Cancel goes back to the choice', async () => {
    askLock.value = true;
    app();
    btn('Set passphrase');
    btn('Cancel');
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
    btn('Set passphrase');
    fireEvent.input(screen.getByPlaceholderText('New passphrase'), { target: { value: 'correct horse' } });
    btn('Save');
    await waitFor(() => expect(screen.getByText('the app')).toBeTruthy());
    expect(fake.calls).toEqual(['enable:passphrase:correct horse']);
  });
});
