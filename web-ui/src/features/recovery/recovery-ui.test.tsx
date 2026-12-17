import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ restoredDevice: vi.fn(async (via: 'code' | 'link'): Promise<void> => void via) }));
vi.mock('../../app/recovery', async (orig) => ({ ...(await orig<typeof import('../../app/recovery')>()), restoredDevice: nav.restoredDevice }));

import { RECOVERY_UNCONFIRMED_KEY, offerRecovery, unconfirmedCode } from '../../app/recovery';
import { entry, readEntry, setEngineForTests } from '../../app/state';
import { type Engine, EngineError } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import { recoveryTarget } from '../onboarding/AccountGone';
import { Onboarding, parseLinkInput } from '../onboarding/Onboarding';
import { AskRecovery } from './Gate';
import { RecoverySettings } from './RecoverySettings';

const CODE = '0CA2 ADJ7 B1MQ N2WW NPZC ZR7H 0A6X 5XCC';

class FakeRec {
  has = false;
  lockKind: 'pin' | 'passphrase' | undefined;
  secret = '';
  calls: string[] = [];
  next: Error | undefined;
  markerAtCreate = false;
  gate: Promise<void> | undefined;
  deleteFails = false;
  restoreErr: Error | undefined;
  get appLockEnabled() {
    return !!this.lockKind;
  }
  get appLockKind() {
    return this.lockKind;
  }
  recoveryStatus = vi.fn(async () => (this.has ? { exists: true as const, createdAt: Date.UTC(2026, 10, 29, 12) } : { exists: false as const }));
  createRecovery = vi.fn(async (secret?: string) => {
    this.calls.push(`create:${secret ?? ''}`);
    this.markerAtCreate = unconfirmedCode();
    if (this.gate) await this.gate;
    if (this.next) throw this.next;
    if (this.lockKind && secret !== this.secret) throw new EngineError('WRONG_PASSPHRASE', 'x', { failures: 1, nextAllowedAt: 0, erase: false });
    this.has = true;
    return { code: CODE };
  });
  deleteRecovery = vi.fn(async () => {
    this.calls.push('delete');
    if (this.deleteFails) throw new EngineError('OFFLINE');
    this.has = false;
  });
  restoreWithCode = vi.fn(async (code: string) => {
    this.calls.push(`restore:${code}`);
    if (this.restoreErr) throw this.restoreErr;
    return { userId: 'u', role: 'user' as const };
  });
  restoreWithLink = vi.fn(async (token: string) => {
    this.calls.push(`link:${token}`);
    if (this.restoreErr) throw this.restoreErr;
    return { userId: 'u', role: 'user' as const };
  });
  previewInvite = vi.fn(async () => undefined);
  movePending = async () => false; // Onboarding asks (QR-move resume)
}

let fake: FakeRec;
beforeEach(() => {
  setDict(en, 'en');
  fake = new FakeRec();
  setEngineForTests(fake as unknown as Engine);
  entry.value = { kind: 'none', value: '' };
  offerRecovery.value = null;
  nav.restoredDevice.mockClear();
  localStorage.clear();
});
afterEach(cleanup);

const btn = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string | RegExp, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });
const tap = (digits: string) => {
  for (const d of digits) fireEvent.click(screen.getByRole('button', { name: d }));
};

describe('Settings > Recovery code', () => {
  it('no code: says so and offers Create; the code is shown once in 8 groups with the warning', async () => {
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    expect(screen.queryByRole('button', { name: 'Replace code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete code' })).toBeNull();
    btn('Create code');
    await screen.findByText('Your recovery code');
    expect([...document.querySelectorAll('.rec-group')].map((g) => g.textContent)).toEqual(CODE.split(' '));
    expect(document.querySelector('.rec-code')!.getAttribute('dir')).toBe('ltr');
    expect(screen.getByText(/Anyone with this code can take over your account/).textContent).toContain('It cannot be shown again');
    expect(fake.createRecovery).toHaveBeenCalledTimes(1);
  });

  it('cannot be finished before the LAST group is retyped (case and Crockford aliases tolerated); Done then shows the date', async () => {
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    const done = (await screen.findByRole('button', { name: 'I saved the code' })) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    type(/type the last group/i, '5XCD');
    expect(screen.getByRole('alert').textContent).toContain('does not match');
    expect(done.disabled).toBe(true);
    type(/type the last group/i, '5xc');
    expect(done.disabled).toBe(true); // still short, no scolding yet
    expect(screen.queryByRole('alert')).toBeNull();
    type(/type the last group/i, '5xcc');
    expect(done.disabled).toBe(false);
    fireEvent.click(done);
    await screen.findByText(/Created on .*2026/);
    expect(screen.getByRole('button', { name: 'Replace code' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete code' })).toBeTruthy();
    expect(screen.queryByText(/0CA2/)).toBeNull(); // the code is gone from the screen for good
  });

  it('Discard removes the code on the server again', async () => {
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    await screen.findByText('Your recovery code');
    btn('Discard this code');
    await screen.findByText('No code yet.');
    expect(fake.calls).toEqual(['create:', 'delete']);
  });

  it('Replace creates a new code (the status stays "created" once it is confirmed)', async () => {
    fake.has = true;
    render(<RecoverySettings />);
    await screen.findByText(/Created on/);
    btn('Replace code');
    await screen.findByText('Your recovery code');
    expect(fake.calls).toEqual(['create:']);
    type(/type the last group/i, '5XCC');
    btn('I saved the code');
    await screen.findByText(/Created on/);
    expect(fake.deleteRecovery).not.toHaveBeenCalled();
  });

  it('Delete asks first and only then deletes', async () => {
    fake.has = true;
    render(<RecoverySettings />);
    await screen.findByText(/Created on/);
    btn('Delete code');
    expect(screen.getByText(/no longer be able to restore this account/)).toBeTruthy();
    btn('Cancel');
    expect(fake.deleteRecovery).not.toHaveBeenCalled();
    btn('Delete code');
    btn('Delete');
    await screen.findByText('No code yet.');
    expect(fake.deleteRecovery).toHaveBeenCalledTimes(1);
  });

  it('with a passphrase lock the passphrase is asked FIRST; a wrong one says so and creates nothing; the right one shows the code', async () => {
    fake.lockKind = 'passphrase';
    fake.secret = 'correct horse';
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    expect(fake.createRecovery).not.toHaveBeenCalled();
    fireEvent.input(await screen.findByPlaceholderText('Passphrase'), { target: { value: 'nope' } });
    btn('Continue');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/wrong/i));
    expect(fake.has).toBe(false);
    fireEvent.input(screen.getByPlaceholderText('Passphrase'), { target: { value: 'correct horse' } });
    btn('Continue');
    await screen.findByText('Your recovery code');
    expect(fake.calls).toEqual(['create:nope', 'create:correct horse']);
  });

  it('with a PIN lock the pad is shown first and the PIN goes to createRecovery', async () => {
    fake.lockKind = 'pin';
    fake.secret = '482915';
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    await screen.findByText('Enter your current PIN');
    tap('482915');
    await screen.findByText('Your recovery code');
    expect(fake.calls).toEqual(['create:482915']);
  });

  it('offline: a calm message, nothing shown', async () => {
    fake.next = new EngineError('OFFLINE');
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('No connection'));
    expect(screen.queryByText('Your recovery code')).toBeNull();
  });
});

describe('an unconfirmed code is never left active', () => {
  const start = async () => {
    const r = render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    await screen.findByText('Your recovery code');
    return r;
  };

  it('the marker is written BEFORE the code is created and cleared by the retype confirmation', async () => {
    await start();
    expect(fake.markerAtCreate).toBe(true);
    expect(localStorage.getItem(RECOVERY_UNCONFIRMED_KEY)).toBe('1');
    type(/type the last group/i, '5XCC');
    btn('I saved the code');
    await screen.findByText(/Created on/);
    expect(unconfirmedCode()).toBe(false);
    expect(fake.deleteRecovery).not.toHaveBeenCalled();
  });

  it('leaving mid-flow deletes the code on the server and clears the marker', async () => {
    const r = await start();
    expect(fake.has).toBe(true);
    r.unmount();
    await waitFor(() => expect(fake.deleteRecovery).toHaveBeenCalledTimes(1));
    expect(fake.has).toBe(false);
    await waitFor(() => expect(unconfirmedCode()).toBe(false));
  });

  it('a response that arrives after the user left is deleted too', async () => {
    let release!: () => void;
    fake.gate = new Promise<void>((r) => (release = r));
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    await waitFor(() => expect(fake.createRecovery).toHaveBeenCalled());
    cleanup(); // left while the request is in flight
    release();
    await waitFor(() => expect(fake.deleteRecovery).toHaveBeenCalledTimes(1));
    expect(fake.has).toBe(false);
  });

  it('if the delete fails the marker stays: after a reload Settings says the code was never confirmed, not "created on"', async () => {
    fake.deleteFails = true;
    const r = await start();
    r.unmount();
    await waitFor(() => expect(fake.deleteRecovery).toHaveBeenCalled());
    expect(unconfirmedCode()).toBe(true);
    expect(fake.has).toBe(true);
    render(<RecoverySettings />); // "reload"
    await screen.findByText('A code was created but never confirmed as saved. Create a new one.');
    expect(screen.queryByText(/Created on/)).toBeNull();
    // creating a new one and confirming clears it
    fake.deleteFails = false;
    btn('Replace code');
    await screen.findByText('Your recovery code');
    type(/type the last group/i, '5XCC');
    btn('I saved the code');
    await screen.findByText(/Created on/);
    expect(unconfirmedCode()).toBe(false);
  });

  it('a refused lock secret never marks anything', async () => {
    fake.lockKind = 'passphrase';
    fake.secret = 'right';
    render(<RecoverySettings />);
    await screen.findByText('No code yet.');
    btn('Create code');
    fireEvent.input(await screen.findByPlaceholderText('Passphrase'), { target: { value: 'wrong' } });
    btn('Continue');
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(unconfirmedCode()).toBe(false);
  });
});

describe('first screen: Restore with recovery code', () => {
  const open = async () => {
    render(<Onboarding />);
    btn('Restore with recovery code');
    await screen.findByRole('heading', { name: 'Restore your account' });
  };

  it('is a small text action on the landing page, under the Start button', () => {
    render(<Onboarding />);
    const b = screen.getByRole('button', { name: 'Restore with recovery code' });
    expect(b.className).toContain('text');
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  it('formats while typing and pasting; no name is asked; submit restores and moves on', async () => {
    await open();
    expect(screen.queryByLabelText(/name/i)).toBeNull();
    const input = screen.getByLabelText('Recovery code') as HTMLInputElement;
    type('Recovery code', '0ca2adj7b1mq');
    expect(input.value).toBe('0CA2 ADJ7 B1MQ');
    fireEvent.paste(input, { clipboardData: { getData: () => '0ca2-adj7-b1mq-n2ww-npzc-zr7h-0a6x-5xcc ' } });
    expect(input.value).toBe(CODE);
    btn('Restore');
    await waitFor(() => expect(nav.restoredDevice).toHaveBeenCalledWith('code'));
    expect(fake.restoreWithCode).toHaveBeenCalledWith(CODE);
  });

  it('says precisely what is wrong with the code (offline checks) and stays calm for the server answers', async () => {
    await open();
    const cases: [Error, RegExp][] = [
      [new EngineError('RECOVERY_CODE_INVALID', 'x', { reason: 'checksum' }), /has a typo/],
      [new EngineError('RECOVERY_CODE_INVALID', 'x', { reason: 'length', got: 12 }), /32 characters, but you entered 12/],
      [new EngineError('RECOVERY_CODE_INVALID', 'x', { reason: 'chars', at: 3 }), /Character 3 is not valid/],
      [new EngineError('RECOVERY_NOT_FOUND'), /No account was found for this code/],
      [new EngineError('RECOVERY_THROTTLED'), /Too many attempts/],
      [new EngineError('OFFLINE'), /No connection/],
      [new EngineError('RECOVERY_FAILED'), /did not work/],
      [new EngineError('RECOVERY_FAILED', 'x', { code: 'bad_link', status: 400 }), /Check the date and time on this phone/],
    ];
    type('Recovery code', CODE);
    for (const [err, re] of cases) {
      fake.restoreErr = err;
      btn('Restore');
      await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(re));
    }
    expect(nav.restoredDevice).not.toHaveBeenCalled();
  });

  it('Back returns to the landing page', async () => {
    await open();
    btn('Back');
    await screen.findByRole('button', { name: 'Start' });
  });
});

describe('/r#token page', () => {
  it('shows the restore screen, does nothing until the tap, then restores with the token', async () => {
    entry.value = { kind: 'restore', value: 'TOKEN123' };
    render(<Onboarding />);
    await screen.findByRole('heading', { name: 'Restore your account' });
    expect(screen.getByText(/Your chats come back/)).toBeTruthy();
    expect(fake.restoreWithLink).not.toHaveBeenCalled();
    btn('Restore on this device');
    await waitFor(() => expect(nav.restoredDevice).toHaveBeenCalledWith('link'));
    expect(fake.restoreWithLink).toHaveBeenCalledWith('TOKEN123');
  });

  it('an expired or used link says so', async () => {
    entry.value = { kind: 'restore', value: 'TOKEN123' };
    fake.restoreErr = new EngineError('RECOVERY_NOT_FOUND');
    render(<Onboarding />);
    await screen.findByRole('heading', { name: 'Restore your account' });
    btn('Restore on this device');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('This link has expired or was already used. Ask for a new one.'));
    expect(nav.restoredDevice).not.toHaveBeenCalled();
  });

  it('parseLinkInput recognises /r#token, still reads setup/invite links, and rejects garbage without throwing', () => {
    expect(parseLinkInput('https://chat.example/r#abcDEF_-123')).toEqual({ kind: 'restore', value: 'abcDEF_-123' });
    expect(parseLinkInput('https://chat.example/r/#tok')).toEqual({ kind: 'restore', value: 'tok' });
    expect(parseLinkInput('https://chat.example/setup#tok')).toEqual({ kind: 'setup', value: 'tok' });
    expect(parseLinkInput('https://chat.example/j#code')).toEqual({ kind: 'invite', value: 'code' });
    expect(parseLinkInput('https://chat.example/r#')).toBeNull();
    expect(parseLinkInput('https://chat.example/r#%E0%A4%A')).toBeNull(); // garbled percent-encoding
    expect(parseLinkInput('')).toBeNull();
    expect(parseLinkInput('hello world')).toBeNull();
  });
});

describe('/r address handling', () => {
  it('readEntry reads the /r fragment; a restore link survives the wipe; garbled encoding is an invalid link', () => {
    expect(readEntry({ pathname: '/r', hash: '#tok_en-1' })).toEqual({ kind: 'restore', value: 'tok_en-1' });
    expect(readEntry({ pathname: '/r', hash: '' }).kind).toBe('none');
    expect(readEntry({ pathname: '/r', hash: '#%E0%A4' }).kind).toBe('invalid');
    const target = new URL(recoveryTarget({ kind: 'restore', value: 'tok_en-1' }), 'http://x');
    expect(target.pathname).toBe('/r');
    expect(readEntry({ pathname: target.pathname, hash: target.hash })).toEqual({ kind: 'restore', value: 'tok_en-1' });
  });
});

describe('after a restore: offer a new code', () => {
  it('"Your code was used. Create a new one now?" with Skip; nothing is shown when not offered', async () => {
    const { rerender } = render(<AskRecovery>app</AskRecovery>);
    expect(screen.getByText('app')).toBeTruthy();
    offerRecovery.value = 'code';
    rerender(<AskRecovery>app</AskRecovery>);
    await screen.findByText('Your code was used');
    expect(screen.getByText(/Create a new recovery code now/)).toBeTruthy();
    expect(screen.queryByText('app')).toBeNull();
    btn('Skip');
    await waitFor(() => expect(screen.getByText('app')).toBeTruthy());
    expect(offerRecovery.value).toBeNull();
    expect(fake.createRecovery).not.toHaveBeenCalled();
  });

  it('Create goes through the same show-once flow and ends the offer when confirmed', async () => {
    offerRecovery.value = 'code';
    render(<AskRecovery>app</AskRecovery>);
    await screen.findByText('Your code was used');
    btn('Create code');
    await screen.findByText('Your recovery code');
    type(/type the last group/i, '5XCC');
    btn('I saved the code');
    await waitFor(() => expect(screen.getByText('app')).toBeTruthy());
    expect(offerRecovery.value).toBeNull();
  });
});
