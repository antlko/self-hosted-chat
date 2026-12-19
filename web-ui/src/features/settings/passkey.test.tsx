import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined), deleteAccountAndErase: vi.fn(async () => undefined), signOutKeepingAccount: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', () => erase);

import { appLock, setEngineForTests } from '../../app/state';
import { type Engine, EngineError } from '../../engine';
import { lang, setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { pk, type PasskeyKey } from './strings';
import { Settings } from './Settings';

class Fake {
  secret = 'a long enough passphrase';
  kind: 'pin' | 'passphrase' = 'passphrase';
  passkey = false;
  support: 'yes' | 'no' | 'unknown' = 'yes';
  finishImpl: () => Promise<void> = async () => undefined;
  calls: string[] = [];
  me = { userId: 'u', deviceId: 'd', role: 'user', fingerprint: 'ab'.repeat(16) };
  appLockEnabled = true;
  get appLockKind() {
    return this.kind;
  }
  get appLockPasskey() {
    return this.passkey;
  }
  getProfile = async () => ({ name: '' });
  getShowPresence = async () => true;
  listInvites = async () => [];
  lockStatus = async () => ({ enabled: true, kind: this.kind, failures: 0, nextAllowedAt: 0, eraseAfter10: false, passkey: this.passkey });
  passkeySupport = async () => this.support;
  passkeyProbeReason = () => 'because';
  async beginPasskeyEnroll(s: string) {
    this.calls.push(`begin:${s}`);
    if (s !== this.secret) throw new EngineError('WRONG_PASSPHRASE', 'x', { failures: 1, nextAllowedAt: 0, erase: false });
  }
  finishPasskeyEnroll = vi.fn(() => {
    this.calls.push('finish');
    return this.finishImpl().then(() => void (this.passkey = true));
  });
  removePasskey = vi.fn(async () => void (this.passkey = false));
}

let fake: Fake;
beforeEach(() => {
  setDict(en, 'en');
  fake = new Fake();
  setEngineForTests(fake as unknown as Engine);
  appLock.value = { enabled: true };
  localStorage.clear();
});
afterEach(cleanup);

const tap = (secret: string) => {
  fireEvent.input(screen.getByLabelText('Passphrase'), { target: { value: secret } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
};
const rowBtn = () => screen.getByRole('button', { name: /^Passkey/ }) as HTMLButtonElement;
const btn = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const openCreate = async () => {
  render(<Settings />);
  await waitFor(() => expect(rowBtn().disabled).toBe(false));
  fireEvent.click(rowBtn());
  tap('a long enough passphrase');
  await waitFor(() => screen.getByRole('button', { name: 'Create passkey' }));
};

describe('Settings: passkey row', () => {
  it('is shown disabled, with the reason, while the lock is off', () => {
    fake.appLockEnabled = false;
    appLock.value = { enabled: false };
    render(<Settings />);
    expect(rowBtn().disabled).toBe(true);
    expect(screen.getByText('Set a password first to use a passkey')).toBeTruthy();
  });

  it('is disabled with a PIN lock and says to switch to a password', async () => {
    fake.kind = 'pin';
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(true));
    expect(screen.getByText('Passkey works with a password, not a PIN. Switch to a password first')).toBeTruthy();
  });

  it('a PIN lock with an already enrolled passkey keeps the row open so it can be removed', async () => {
    fake.kind = 'pin';
    fake.passkey = true;
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(false));
    fireEvent.click(rowBtn());
    expect(screen.getByRole('button', { name: 'Remove passkey' })).toBeTruthy();
  });

  it('sits right after the PIN rows and shows the sub-text', async () => {
    render(<Settings />);
    const names = screen.getAllByRole('button').map((b) => b.textContent ?? '');
    const i = names.findIndex((n) => n.startsWith('Passkey'));
    expect(names[i - 1]).toBe('Switch to PIN');
    expect(names[i]).toContain('Unlock with Face ID, Touch ID or your device passcode');
    expect(screen.getByText(/A passkey makes unlocking quick/)).toBeTruthy();
  });

  it('support "no": the row is disabled and says why', async () => {
    fake.support = 'no';
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(true));
    expect(screen.getByText('This browser cannot use a passkey to protect your data (because)')).toBeTruthy();
  });

  it('wrong PIN stops at the check and never reaches the authenticator', async () => {
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(false));
    fireEvent.click(rowBtn());
    tap('wrong one wrong one');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Wrong passphrase'));
    expect(fake.finishPasskeyEnroll).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Create passkey' })).toBeNull();
  });

  it('enrol: PIN, then the Create button calls finish straight from the tap; the row shows On', async () => {
    await openCreate();
    expect(fake.calls).toEqual(['begin:a long enough passphrase']);
    btn('Create passkey');
    expect(fake.finishPasskeyEnroll).toHaveBeenCalledTimes(1); // synchronously inside the click
    await waitFor(() => expect(screen.getByRole('button', { name: /^Passkey/ })).toBeTruthy());
    expect(rowBtn().textContent).toContain('On');
  });

  it('cancel: a quiet "Cancelled", the same button retries', async () => {
    fake.finishImpl = async () => {
      throw new EngineError('PASSKEY_CANCELLED', 'x');
    };
    await openCreate();
    btn('Create passkey');
    await waitFor(() => screen.getByText('Cancelled'));
    expect(screen.queryByRole('alert')).toBeNull();
    fake.finishImpl = async () => undefined;
    btn('Create passkey');
    await waitFor(() => expect(rowBtn().textContent).toContain('On'));
    expect(fake.finishPasskeyEnroll).toHaveBeenCalledTimes(2);
  });

  it('unsupported at enrol: back to the secret step with the same reason', async () => {
    fake.finishImpl = async () => {
      throw new EngineError('PASSKEY_UNSUPPORTED', 'x');
    };
    await openCreate();
    btn('Create passkey');
    // the engine's reason is shown after the sentence, so a report says which authenticator answered
    await waitFor(() => screen.getByText('This browser cannot use a passkey to protect your data (x)'));
    expect(screen.queryByRole('button', { name: 'Create passkey' })).toBeNull();
  });

  it('an expired hold (120 s) restarts from the PIN with a message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await openCreate();
      vi.advanceTimersByTime(116_000);
      await waitFor(() => screen.getByText(/took too long/));
      expect(screen.getByLabelText('Passphrase')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('enrolled: replace and remove (remove asks first)', async () => {
    fake.passkey = true;
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(false));
    expect(rowBtn().textContent).toContain('On');
    fireEvent.click(rowBtn());
    expect(screen.getByRole('button', { name: 'Replace passkey' })).toBeTruthy();
    btn('Remove passkey');
    expect(screen.getByText(/Remove the passkey\?/)).toBeTruthy();
    expect(fake.removePasskey).not.toHaveBeenCalled();
    btn('Remove');
    await waitFor(() => expect(fake.removePasskey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(rowBtn().textContent).not.toContain('On'));
  });

  it('replace goes through the PIN again', async () => {
    fake.passkey = true;
    render(<Settings />);
    await waitFor(() => expect(rowBtn().disabled).toBe(false));
    fireEvent.click(rowBtn());
    btn('Replace passkey');
    expect(screen.getByLabelText('Passphrase')).toBeTruthy();
  });
});

describe('passkey strings', () => {
  it('exist in en, ru and uk, and ru/uk are translated', () => {
    const keys = ['needPass', 'needPassPin', 'passMin', 'passShort', 'passWeak', 'passkeyPin', 'row', 'sub', 'on', 'unsupported', 'hint', 'createTitle', 'createBody', 'create', 'cancelled', 'expired', 'failed', 'manageBody', 'replace', 'remove', 'removeAsk', 'removeYes', 'added', 'removed', 'unlock', 'unlockFailed'] as PasskeyKey[];
    const text = (l: 'en' | 'ru' | 'uk') => {
      lang.value = l;
      return keys.map((k) => pk(k));
    };
    const [e, r, u] = [text('en'), text('ru'), text('uk')];
    lang.value = 'en';
    for (const arr of [e, r, u]) for (const v of arr) expect(v.length).toBeGreaterThan(0);
    keys.forEach((k, i) => {
      if (k === 'row') return; // the product word stays "Passkey"
      expect(r[i]).not.toBe(e[i]);
      expect(u[i]).not.toBe(e[i]);
      expect(u[i]).not.toBe(r[i]);
    });
  });
});
