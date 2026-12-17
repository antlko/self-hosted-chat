import { useEffect, useRef, useState } from 'preact/hooks';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { tryUnlock, type LockFailure } from '../../app/applock';
import { boot, engine, unlockWithPasskey } from '../../app/state';
import { EngineError } from '../../engine';
import { t } from '../../i18n';
import { pk } from '../settings/strings';
import { IconFingerprint } from '../../ui/Icons';
import { PinPad } from '../../ui/PinPad';
import { LockWait, useCountdown } from './LockWait';

/** "Forgot passphrase / PIN?": the honest truth and two ways out. Nothing here needs the keys: only the browser data and the session cookie. */
function Forgot({ close, pin }: { close: () => void; pin: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'last-admin' | 'offline' | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !busy && close();
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [busy]);
  const signOut = () => {
    setBusy(true);
    void eraseThisDevice();
  };
  const del = async () => {
    setBusy(true);
    setProblem(null);
    const r = await deleteAccountAndErase();
    if (r) {
      setProblem(r);
      setBusy(false);
    }
  };
  return (
    <main class="onboard">
      <div class="card" role="dialog" aria-modal="true" aria-labelledby="forgot-title">
        <h2 id="forgot-title" class="big-msg">{t(pin ? 'forgot.title.pin' : 'forgot.title')}</h2>
        <p>{t(pin ? 'forgot.body.pin' : 'forgot.body')}</p>
        {problem && (
          <p class="error" role="alert">
            {t(problem === 'offline' ? 'acct.offline' : 'acct.lastAdmin')}
          </p>
        )}
        <div class="stack">
          <button ref={cancel} type="button" class="btn secondary" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </button>
          <button type="button" class="btn primary" disabled={busy} onClick={signOut}>
            {t(busy ? 'acct.working' : 'forgot.signout')}
          </button>
          <p class="set-hint">{t('forgot.signout.hint')}</p>
          <button type="button" class="btn danger" disabled={busy} onClick={() => void del()}>
            {t(busy ? 'acct.working' : 'forgot.delete')}
          </button>
          <p class="set-hint">{t('forgot.delete.hint')}</p>
          {problem === 'offline' && (
            <button type="button" class="btn secondary" disabled={busy} onClick={() => { setBusy(true); void signOutKeepingAccount(); }}>
              {t('acct.signoutAnyway')}
            </button>
          )}
        </div>
      </div>
    </main>
  );
}

export function Unlock() {
  const pin = engine.appLockKind === 'pin';
  const [forgot, setForgot] = useState(false);
  const [pass, setPass] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState(0);
  const [failures, setFailures] = useState(0);
  const [erase, setErase] = useState(false);
  const [passkey, setPasskey] = useState(false);
  const [pkBusy, setPkBusy] = useState(false);
  const [pkBad, setPkBad] = useState(false);
  const left = useCountdown(until);
  const throttled = left > 0;
  // the wait survives a reload: it comes from the store, not from this component
  useEffect(() => {
    let live = true;
    engine.lockStatus().then(
      (s) => {
        if (!live) return;
        setUntil(s.nextAllowedAt);
        setFailures(s.failures);
        setErase(s.eraseAfter10);
        if (s.passkey === true) {
          setPasskey(true);
          void tryPasskey(true); // once per mount; a refusal (Safari wants a tap) leaves the button
        }
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  /** true = unlocked */
  const attempt = async (secret: string): Promise<boolean> => {
    setBad(false);
    const f: LockFailure | null = await tryUnlock(secret);
    if (!f) {
      boot.value = 'ready';
      return true;
    }
    setUntil(f.until);
    setFailures(f.failures);
    setBad(f.kind === 'wrong');
    return false;
  };
  /** Unlock with the passkey: never a guess, so it ignores the countdown. `auto` = the prompt on mount: every failure stays silent. */
  const tryPasskey = async (auto: boolean): Promise<void> => {
    if (pkBusy) return;
    // the prompt on mount must not grey out the button: a dialog the browser never shows (or one waiting for a phone) would leave no way to tap again
    if (!auto) setPkBusy(true);
    setPkBad(false);
    try {
      await unlockWithPasskey();
      boot.value = 'ready';
    } catch (e) {
      if (!auto && !(e instanceof EngineError && e.code === 'PASSKEY_CANCELLED')) setPkBad(true);
    } finally {
      if (!auto) setPkBusy(false);
    }
  };
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy || throttled || !pass) return;
    setBusy(true);
    try {
      await attempt(pass);
    } finally {
      setBusy(false);
    }
  };
  if (forgot) return <Forgot pin={pin} close={() => setForgot(false)} />;
  /** The fingerprint key: a round icon button (in the empty slot of the PIN pad; under the field for a passphrase). The words stay in the label for screen readers and the tooltip. */
  const bioKey = passkey && (
    <button type="button" class="pin-key pin-bio" disabled={pkBusy} aria-label={pk('unlock')} title={pk('unlock')} onClick={() => void tryPasskey(false)}>
      <IconFingerprint />
    </button>
  );
  const pkError = passkey && (
    <>
      {pkBad && (
        <p class="error" role="alert">
          {pk('unlockFailed')}
        </p>
      )}
    </>
  );
  const status = (
    <>
      {bad && !throttled && (
        <p class="error" role="alert">
          {t(pin ? 'pin.wrong' : 'lock.wrong')}
        </p>
      )}
      <LockWait left={left} />
      {erase && failures >= 3 && <p class="set-hint">{t('lock.eraseLeft', { n: Math.max(0, 10 - failures) })}</p>}
    </>
  );
  const forgotBtn = (
    <button type="button" class="btn text" disabled={busy} onClick={() => setForgot(true)}>
      {t(pin ? 'lock.forgot.pin' : 'lock.forgot')}
    </button>
  );
  if (pin) {
    return (
      <main class="onboard">
        <div class="card pin-card">
          <h2 class="big-msg">{t('pin.enter')}</h2>
          <PinPad disabled={throttled} onComplete={(p) => attempt(p)} extra={bioKey} />
          {pkError}
          {status}
          {forgotBtn}
        </div>
      </main>
    );
  }
  return (
    <main class="onboard">
      <form class="card" onSubmit={submit}>
        <label class="field-label" for="pass">
          {t('lock.pass')}
        </label>
        <input id="pass" class="input" type="password" autocomplete="current-password" autofocus disabled={throttled} value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} />
        {status}
        <button type="submit" class="btn primary" disabled={busy || throttled || !pass}>
          {t('lock.unlock')}
        </button>
        {bioKey && <div class="pin-bio-row">{bioKey}</div>}
        {pkError}
        {forgotBtn}
      </form>
    </main>
  );
}

/** Another tab owns the account (one button takes it over: that tab turns passive by itself) or the browser has no Web Locks (calm line, no action). */
export function OtherTab({ unsupported }: { unsupported?: boolean }) {
  const [busy, setBusy] = useState(false);
  const useHere = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await engine.takeOver(); // tabState -> 'active' re-renders App into the Shell
    } catch {
      // not queued / refused: the screen stays, the button comes back
    } finally {
      setBusy(false);
    }
  };
  return (
    <main class="onboard">
      <div class="card">
        <p class="big-msg">{unsupported ? t('tab.unsupported') : t('tab.other')}</p>
        {!unsupported && (
          <button type="button" class="btn primary" disabled={busy} onClick={useHere}>
            {t('tab.use')}
          </button>
        )}
      </div>
    </main>
  );
}
