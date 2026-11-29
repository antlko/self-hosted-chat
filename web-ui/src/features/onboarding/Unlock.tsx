import { useState } from 'preact/hooks';
import { boot, engine, unlock } from '../../app/state';
import { t } from '../../i18n';

export function Unlock() {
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
