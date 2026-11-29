import { useEffect, useRef, useState } from 'preact/hooks';
import { deleteAccountAndErase, eraseThisDevice, signOutKeepingAccount } from '../../app/erase';
import { boot, engine, unlock } from '../../app/state';
import { t } from '../../i18n';

/** "Forgot passphrase?": the honest truth and two ways out. Nothing here needs the keys: only the browser data and the session cookie. */
function Forgot({ close }: { close: () => void }) {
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
        <h2 id="forgot-title" class="big-msg">{t('forgot.title')}</h2>
        <p>{t('forgot.body')}</p>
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
  const [forgot, setForgot] = useState(false);
  const [pass, setPass] = useState('');
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy || !pass) return;
    setBusy(true);
    setBad(false);
    try {
      const ok = await unlock(pass);
      if (ok) boot.value = 'ready';
      else setBad(true);
    } finally {
      setBusy(false);
    }
  };
  if (forgot) return <Forgot close={() => setForgot(false)} />;
  return (
    <main class="onboard">
      <form class="card" onSubmit={submit}>
        <label class="field-label" for="pass">
          {t('lock.pass')}
        </label>
        <input id="pass" class="input" type="password" autocomplete="current-password" autofocus value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} />
        {bad && (
          <p class="error" role="alert">
            {t('lock.wrong')}
          </p>
        )}
        <button type="submit" class="btn primary" disabled={busy || !pass}>
          {t('lock.unlock')}
        </button>
        <button type="button" class="btn text" disabled={busy} onClick={() => setForgot(true)}>
          {t('lock.forgot')}
        </button>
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
