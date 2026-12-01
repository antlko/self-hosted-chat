import { useState } from 'preact/hooks';
import { restoredDevice } from '../../app/recovery';
import { engine, entry } from '../../app/state';
import { formatTyping } from '../../crypto/recovery';
import { t } from '../../i18n';
import { restoreMessage } from './messages';

/** First-run screen: enter the recovery code. Checked offline first (typos get a precise message); the server only ever says "not found". */
export function RestoreWithCode({ onBack }: { onBack: () => void }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await engine.restoreWithCode(code);
      await restoredDevice('code');
    } catch (e) {
      setErr(restoreMessage(e, 'code'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main class="onboard">
      <form class="card" onSubmit={go}>
        <h1 class="big-msg">{t('rec.restore.title')}</h1>
        <p>{t('rec.restore.body')}</p>
        <label class="field-label" for="rec-code">
          {t('rec.restore.input')}
        </label>
        <input
          id="rec-code"
          class="input rec-input"
          type="text"
          dir="ltr"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck={false}
          autofocus
          value={code}
          disabled={busy}
          onInput={(ev) => setCode(formatTyping((ev.target as HTMLInputElement).value))}
          onPaste={(ev) => {
            const text = ev.clipboardData?.getData('text');
            if (text) {
              ev.preventDefault();
              setCode(formatTyping(text));
            }
          }}
        />
        {err && (
          <p class="error" role="alert">
            {err}
          </p>
        )}
        <button type="submit" class="btn primary" disabled={busy || !code}>
          {t(busy ? 'rec.restore.working' : 'rec.restore.go')}
        </button>
        <button type="button" class="btn text" disabled={busy} onClick={onBack}>
          {t('common.back')}
        </button>
      </form>
    </main>
  );
}

/** `/r#<token>`: the operator's one-time restore link. Needs the user's tap (like an invite): nothing happens on page load. */
export function RestoreWithLink({ token, onBack }: { token: string; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      await engine.restoreWithLink(token);
      await restoredDevice('link');
    } catch (e) {
      setErr(restoreMessage(e, 'link'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main class="onboard">
      <div class="card">
        <h1 class="big-msg">{t('rec.link.title')}</h1>
        <p>{t('rec.link.body')}</p>
        {err && (
          <p class="error" role="alert">
            {err}
          </p>
        )}
        <button type="button" class="btn primary" disabled={busy} onClick={() => void go()}>
          {t(busy ? 'rec.restore.working' : 'rec.link.go')}
        </button>
        <button type="button" class="btn text" disabled={busy} onClick={onBack}>
          {t('common.back')}
        </button>
      </div>
    </main>
  );
}

export const resetRestoreEntry = (): void => {
  entry.value = { kind: 'none', value: '' };
};
