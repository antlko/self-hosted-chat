import { useState } from 'preact/hooks';
import { eraseThisDevice } from '../../app/erase';
import { accountGone, openedWith } from '../../app/state';
import { t } from '../../i18n';

/** Where "Start over" lands: a setup/invite link this page was opened with survives the wipe (the fragment is read again on the next boot). */
export function recoveryTarget(o: { kind: string; value: string }): string {
  if (o.kind === 'setup') return `/setup#${encodeURIComponent(o.value)}`;
  if (o.kind === 'restore') return `/r#${encodeURIComponent(o.value)}`;
  if (o.kind === 'invite') return `/j#${encodeURIComponent(o.value)}`;
  return '/';
}

/** The server no longer knows (or has turned off) this account: one calm sentence, one big button. */
export function AccountGone() {
  const [busy, setBusy] = useState(false);
  const start = () => {
    if (busy) return;
    setBusy(true);
    void eraseThisDevice({ to: recoveryTarget(openedWith) });
  };
  return (
    <main class="onboard">
      <div class="card" role="alert">
        <h1 class="big-msg">{t(accountGone.value === 'moved' ? 'acct.gone.movedTitle' : 'acct.gone.title')}</h1>
        <p>{t(accountGone.value === 'moved' ? 'acct.gone.moved' : accountGone.value === 'disabled' ? 'acct.gone.disabled' : 'acct.gone.missing')}</p>
        <button type="button" class="btn primary big" disabled={busy} autofocus onClick={start}>
          {t(busy ? 'acct.gone.working' : 'acct.gone.start')}
        </button>
      </div>
    </main>
  );
}
