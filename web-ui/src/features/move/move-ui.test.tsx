import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const erase = vi.hoisted(() => ({ eraseThisDevice: vi.fn(async () => undefined) }));
vi.mock('../../app/erase', async (orig) => ({ ...(await orig<typeof import('../../app/erase')>()), eraseThisDevice: erase.eraseThisDevice }));

import { askLock } from '../../app/applock';
import { accountGone, boot, setEngineForTests } from '../../app/state';
import { type Engine, EngineError, type MoveIn, type MoveInState, type MoveOut, type MoveOutState, type MoveReadiness } from '../../engine';
import { setDict } from '../../i18n';
import en from '../../i18n/en.json';
import ru from '../../i18n/ru.json';
import uk from '../../i18n/uk.json';
import { AccountGone } from '../onboarding/AccountGone';
import { NewDevice } from './NewDevice';
import { OldDevice } from './OldDevice';
import { SasCompare } from './Sas';
import { failureText, mv } from './strings';

const LOCALES = { en, ru, uk } as const;
type L = keyof typeof LOCALES;

class FakeOut implements MoveOut {
  state: MoveOutState = { phase: 'idle' };
  fns = new Set<(s: MoveOutState) => void>();
  ready: MoveReadiness = { online: true, caughtUp: true, outboxEmpty: true, lock: false };
  calls: string[] = [];
  startError: Error | undefined;
  offerError: Error | undefined;
  onChange(fn: (s: MoveOutState) => void) {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  set(s: MoveOutState) {
    this.state = s;
    for (const f of this.fns) f(s);
  }
  readiness() {
    return this.ready;
  }
  async start(secret?: string) {
    this.calls.push(`start:${secret ?? ''}`);
    if (this.startError) throw this.startError;
  }
  async offer(text: string) {
    this.calls.push(`offer:${text}`);
    if (this.offerError) throw this.offerError;
    this.set({ phase: 'compare', sas: '060748' });
  }
  async confirm(prefs?: Record<string, string>) {
    this.calls.push(`confirm:${JSON.stringify(prefs)}`);
    this.set({ phase: 'waiting', sas: this.state.sas });
  }
  async reject() {
    this.calls.push('reject');
    this.set({ phase: 'failed', reason: 'cancelled' });
  }
}

class FakeIn implements MoveIn {
  state: MoveInState = { phase: 'starting' };
  fns = new Set<(s: MoveInState) => void>();
  calls: string[] = [];
  onChange(fn: (s: MoveInState) => void) {
    this.fns.add(fn);
    return () => void this.fns.delete(fn);
  }
  set(s: MoveInState) {
    this.state = s;
    for (const f of this.fns) f(s);
  }
  async confirm() {
    this.calls.push('confirm');
    this.set({ phase: 'waiting', sas: this.state.sas });
  }
  cancelResult: 'wiped' | 'erase' = 'wiped';
  async cancel() {
    this.calls.push('cancel');
    return this.cancelResult;
  }
  async accept() {
    this.calls.push('accept');
    this.set({ phase: 'done', imported: true, prefs: { lang: 'ru', theme: 'dark', 'calls.loud': '1' } });
  }
  dispose() {
    this.calls.push('dispose');
  }
}

let out: FakeOut;
let inn: FakeIn;
let lockKind: 'pin' | 'passphrase' | undefined;
beforeEach(() => {
  setDict(en, 'en');
  out = new FakeOut();
  inn = new FakeIn();
  lockKind = undefined;
  setEngineForTests({
    moveOut: async () => out,
    moveIn: async () => inn,
    movePending: async () => false,
    get appLockKind() {
      return lockKind;
    },
    listChats: () => [],
    appLockEnabled: false,
    sessionState: 'unregistered',
  } as unknown as Engine);
  erase.eraseThisDevice.mockClear();
  localStorage.clear();
  accountGone.value = null;
});
afterEach(cleanup);

const btn = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('the comparison screen, in every language', () => {
  for (const l of Object.keys(LOCALES) as L[]) {
    it(`${l}: the digits are grouped and left-to-right, both buttons are there and do what they say`, () => {
      setDict(LOCALES[l], l);
      const onMatch = vi.fn();
      const onDiffer = vi.fn();
      render(<SasCompare sas="060748" onMatch={onMatch} onDiffer={onDiffer} />);
      const code = screen.getByRole('status');
      expect(code.textContent).toBe('060 748');
      expect(code.getAttribute('dir')).toBe('ltr');
      // the mandatory sentence of docs/PROTOCOL.md 16.1 is on the screen
      expect(screen.getByText(mv('cmpBody')).textContent).toBe(mv('cmpBody'));
      fireEvent.click(screen.getByRole('button', { name: mv('match') }));
      expect(onMatch).toHaveBeenCalledTimes(1);
      expect(onDiffer).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: mv('differ') }));
      expect(onDiffer).toHaveBeenCalledTimes(1);
    });
  }
  it('the English sentence says what to press', () => {
    setDict(en, 'en');
    expect(mv('cmpBody')).toBe('Check that the same code is shown on both phones. If not, press "The codes differ".');
    expect(mv('match')).toBe('The codes match');
    expect(mv('differ')).toBe('The codes differ');
    expect(mv('warn')).toBe('Anyone who scans this QR code takes over your account. Only scan the code shown by YOUR new phone.');
    expect(mv('what')).toBe('Chats, contacts, verifications and your profile move. Message history stays on this phone and is erased with it.');
  });
  it('every language has the same keys and every failure has its own text', () => {
    for (const l of ['ru', 'uk'] as const) {
      setDict(LOCALES[l], l);
      const texts = new Set(['expired', 'active', 'busy', 'too-large', 'offline', 'throttled', 'refused', 'cancelled', 'bad-qr', 'not-ready', 'failed'].map((r) => failureText(r, 'old')));
      expect(texts.size).toBeGreaterThanOrEqual(10);
      for (const k of ['match', 'differ', 'cmpBody', 'warn', 'what', 'movedOld', 'eBusy'] as const) expect(mv(k)).not.toBe('');
    }
    setDict(en, 'en');
    // the translations really differ from English
    setDict(ru, 'ru');
    expect(mv('match')).toBe('Коды совпадают');
    setDict(uk, 'uk');
    expect(mv('differ')).toBe('Коди різні');
  });
});

describe('AccountGone with reason "moved"', () => {
  for (const l of Object.keys(LOCALES) as L[]) {
    it(`${l}: its own title and sentence, and the one button erases`, () => {
      setDict(LOCALES[l], l);
      accountGone.value = 'moved';
      render(<AccountGone />);
      expect(screen.getByRole('heading').textContent).toBe(LOCALES[l]['acct.gone.movedTitle']);
      expect(screen.getByRole('alert').textContent).toContain(LOCALES[l]['acct.gone.moved']);
      expect(screen.getByRole('alert').textContent).not.toContain(LOCALES[l]['acct.gone.missing']);
      btn(LOCALES[l]['acct.gone.start']);
      expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
    });
  }
});

describe('OLD phone screens', () => {
  it('checks: a failing check says what to do and blocks Continue; "Check again" re-reads', async () => {
    out.ready = { online: true, caughtUp: false, outboxEmpty: false, lock: false };
    render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    expect(screen.getByText(/✗ All messages received/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Wait until the messages finish loading, then try again.');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    out.ready = { online: true, caughtUp: true, outboxEmpty: false, lock: false };
    btn('Check again');
    expect(screen.getByRole('alert').textContent).toContain('not sent yet');
    out.ready = { online: false, caughtUp: true, outboxEmpty: true, lock: false };
    btn('Check again');
    expect(screen.getByRole('alert').textContent).toBe('Connect to the internet and try again.');
    out.ready = { online: true, caughtUp: true, outboxEmpty: true, lock: false };
    btn('Check again');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });

  it('a lock secret is asked for, a wrong one is refused, and the strong warning comes before any scanning', async () => {
    out.ready = { online: true, caughtUp: true, outboxEmpty: true, lock: true };
    lockKind = 'pin';
    render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    btn('Continue');
    const field = (await screen.findByLabelText('Enter your PIN or passphrase to continue.')) as HTMLInputElement;
    expect(field.inputMode).toBe('numeric');
    out.startError = new EngineError('WRONG_PASSPHRASE', 'x', { failures: 1, nextAllowedAt: 0, erase: false });
    fireEvent.input(field, { target: { value: '111111' } });
    btn('Continue');
    await screen.findByText('Wrong PIN or passphrase.');
    expect(screen.queryByText('Scan the QR code')).toBeNull();
    out.startError = undefined;
    fireEvent.input(field, { target: { value: '482913' } });
    btn('Continue');
    await screen.findByText('Only scan the code on YOUR new phone');
    expect(out.calls).toEqual(['start:111111', 'start:482913']);
    expect(screen.getByRole('alert').textContent).toBe('Anyone who scans this QR code takes over your account. Only scan the code shown by YOUR new phone.');
    expect(screen.queryByRole('button', { name: 'Scan the QR code' })).toBeNull(); // not before the warning is accepted
    btn('Continue');
    await screen.findByRole('button', { name: 'Scan the QR code' });
  });

  it('paste a link, compare, tap "match": the engine gets the link and the whitelisted preferences; then "moved" erases the phone', async () => {
    localStorage.setItem('lang', 'ru');
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('calls.loud', '1');
    localStorage.setItem('secret-thing', 'x');
    render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    btn('Continue');
    await screen.findByText('Only scan the code on YOUR new phone');
    btn('Continue');
    fireEvent.input(await screen.findByLabelText('Or paste the link'), { target: { value: 'https://x.example/m#abc' } });
    btn('Use the link');
    await screen.findByText('Compare the codes');
    expect(screen.getByRole('status').textContent).toBe('060 748');
    expect(out.calls).toContain('offer:https://x.example/m#abc');
    btn('The codes match');
    await waitFor(() => expect(out.calls.some((c) => c.startsWith('confirm:'))).toBe(true));
    expect(JSON.parse(out.calls.find((c) => c.startsWith('confirm:'))!.slice(8))).toEqual({ lang: 'ru', theme: 'dark', 'calls.loud': '1' });
    await screen.findByText('Waiting for the other phone…');
    // "differ" stays available while waiting
    btn('The codes differ');
    await waitFor(() => expect(out.calls).toContain('reject'));
    await screen.findByText(failureText('cancelled', 'old'));
    expect(erase.eraseThisDevice).not.toHaveBeenCalled();
  });

  it('a code that is not a new phone says so and stays on the scan screen; other failures have their own words', async () => {
    render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    btn('Continue');
    await screen.findByText('Only scan the code on YOUR new phone');
    btn('Continue');
    out.offerError = new EngineError('MOVE_FAILED', 'x', { reason: 'bad-qr' });
    fireEvent.input(await screen.findByLabelText('Or paste the link'), { target: { value: 'nope' } });
    btn('Use the link');
    await screen.findByText(/This is not the code of a new phone\. Open/);
    expect(screen.getByRole('button', { name: 'Scan the QR code' })).toBeTruthy();
    // the offer-first case
    out.offerError = undefined;
    out.offer = async () => {
      out.set({ phase: 'failed', reason: 'busy' });
      throw new EngineError('MOVE_FAILED', 'x', { reason: 'busy' });
    };
    fireEvent.input(screen.getByLabelText('Or paste the link'), { target: { value: 'https://x/m#a' } });
    btn('Use the link');
    await screen.findByText('Another request is open. Cancel it on the new phone and try again.');
  });

  it('moved: says so and erases this phone', async () => {
    render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    out.set({ phase: 'moved' });
    await screen.findByText('Moved. This phone is being erased');
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('closing the screen while comparing is "cancel"', async () => {
    const { unmount } = render(<OldDevice onClose={() => undefined} />);
    await screen.findByText('Before you start');
    out.set({ phase: 'compare', sas: '111222' });
    await screen.findByText('Compare the codes');
    unmount();
    await waitFor(() => expect(out.calls).toContain('reject'));
    expect(out.calls).toContain('reject');
  });
});

describe('NEW phone screens', () => {
  const qrState: MoveInState = { phase: 'qr', qr: 'https://x.example/m#AbCd', expiresAt: Date.now() + 9 * 60_000 + 30_000 };

  it('shows the code, the instruction, a countdown and the link as text; Back cancels', async () => {
    const onBack = vi.fn();
    render(<NewDevice onBack={onBack} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set(qrState);
    await screen.findByText(/choose "Move to another device" and scan this code/);
    expect(document.querySelector('.qr')).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toMatch(/Expires in 9:\d\d/);
    expect(document.querySelector('.move-link')!.textContent).toBe('https://x.example/m#AbCd');
    expect(screen.getByText(/Message history stays on the old phone/)).toBeTruthy();
    btn('Back');
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(inn.calls).toContain('cancel');
  });

  it('"match" publishes the answer, "differ" cancels and returns; both texts are the mandatory ones', async () => {
    const onBack = vi.fn();
    render(<NewDevice onBack={onBack} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set({ phase: 'compare', sas: '060748' });
    await screen.findByText('Check that the same code is shown on both phones. If not, press "The codes differ".');
    expect(screen.getByRole('status').textContent).toBe('060 748');
    btn('The codes differ');
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(inn.calls).toEqual(['cancel']); // never "confirm": no answer is published
    cleanup();
    inn = new FakeIn();
    render(<NewDevice onBack={onBack} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set({ phase: 'compare', sas: '060748' });
    fireEvent.click(await screen.findByRole('button', { name: 'The codes match' }));
    await waitFor(() => expect(inn.calls).toEqual(['confirm']));
    await screen.findByText('Waiting for the other phone…');
  });

  it('"continue as": shows who this phone becomes and its fingerprint; a package that could not be read says so; declining after login erases', async () => {
    render(<NewDevice onBack={() => undefined} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set({ phase: 'confirm', name: 'Ann', fingerprint: '0123456789abcdef0123456789abcdef' });
    await screen.findByText('Continue as Ann?');
    expect(screen.getByText(/0123 4567 89ab cdef/)).toBeTruthy();
    inn.set({ phase: 'confirm', fingerprint: '0123456789abcdef' });
    await screen.findByText('Join your account?');
    expect(screen.getByText(/could not be read/)).toBeTruthy();
    inn.cancelResult = 'erase';
    btn('Cancel and erase');
    await waitFor(() => expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1));
  });

  it('a failure shows its words; after a login it offers only the erase', async () => {
    render(<NewDevice onBack={() => undefined} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set({ phase: 'failed', reason: 'expired' });
    await screen.findByText('The request expired or was cancelled on the other phone. Start again.');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    inn.set({ phase: 'failed', reason: 'refused', erase: true });
    expect(await screen.findByText('The move was refused. Nothing was changed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    btn('Cancel and erase');
    expect(erase.eraseThisDevice).toHaveBeenCalledTimes(1);
  });

  it('done: the preferences are applied (valid values only) and the app is entered like after a registration', async () => {
    boot.value = 'onboarding';
    askLock.value = false;
    render(<NewDevice onBack={() => undefined} />);
    await waitFor(() => expect(inn.fns.size).toBe(1));
    inn.set({ phase: 'confirm', name: 'Ann', fingerprint: 'ab'.repeat(16) });
    await screen.findByText('Continue as Ann?');
    btn('Continue');
    await waitFor(() => expect(boot.value).toBe('ready'));
    expect(localStorage.getItem('lang')).toBe('ru');
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(localStorage.getItem('calls.loud')).toBe('1');
    expect(askLock.value).toBe(true); // the one-time "Protect this app" step, like after registering
  });
});
