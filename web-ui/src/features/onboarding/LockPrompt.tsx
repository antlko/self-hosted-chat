import { useState } from 'preact/hooks';
import { appLock, chats, engine } from '../../app/state';
import { lsGet, lsSet } from '../../app/storage';
import { t } from '../../i18n';
import { IconLock } from '../../ui/Icons';

const KEY = 'lock-prompt-dismissed';

/** Gentle one-tap offer to protect the app with a passphrase, shown once the first chat exists. Skippable. */
export function LockPrompt() {
  const [dismissed, setDismissed] = useState(() => lsGet(KEY) === '1');
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  if (dismissed || appLock.value.enabled || chats.value.length === 0) return null;
  const dismiss = () => {
    lsSet(KEY, '1');
    setDismissed(true);
  };
  const save = async (e: Event) => {
    e.preventDefault();
    if (!pass || busy) return;
    setBusy(true);
    try {
      await engine.enableAppLock(pass);
      appLock.value = { enabled: true };
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="lockprompt">
      {!open ? (
        <>
          <span class="lp-title">
            <IconLock />
            {t('lock.prompt')}
          </span>
          <span class="lp-actions">
            <button type="button" class="btn primary small" onClick={() => setOpen(true)}>
              {t('lock.set')}
            </button>
            <button type="button" class="btn text small" onClick={dismiss}>
              {t('lock.notNow')}
            </button>
          </span>
        </>
      ) : (
        <form onSubmit={save} class="lp-form">
          <input class="input" type="password" autocomplete="new-password" aria-label={t('lock.new')} placeholder={t('lock.new')} autofocus value={pass} onInput={(e) => setPass((e.target as HTMLInputElement).value)} />
          <span class="lp-actions">
            <button type="submit" class="btn primary small" disabled={!pass || busy}>
              {t('common.save')}
            </button>
            <button type="button" class="btn text small" onClick={dismiss}>
              {t('lock.notNow')}
            </button>
          </span>
        </form>
      )}
    </div>
  );
}
