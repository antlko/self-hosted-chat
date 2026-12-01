import { OtherTab, Unlock } from './features/onboarding/Unlock';
import { LangPicker, needsLangChoice } from './features/onboarding/LangPicker';
import { Onboarding } from './features/onboarding/Onboarding';
import { AskLock } from './features/onboarding/AskLock';
import { AskRecovery } from './features/recovery/Gate';
import { MoveResume } from './features/move/Gate';
import { AskInstall } from './features/notifications/AskInstall';
import { AskNotifications } from './features/notifications/AskNotifications';
import { Shell } from './app/Shell';
import { Toasts } from './ui/Toasts';
import { AccountGone } from './features/onboarding/AccountGone';
import { eraseNote } from './app/eraseNote';
import { accountGone, boot, tabState } from './app/state';
import { t } from './i18n';

/** One calm line after an erase that could not remove the account from the server. */
function EraseNote() {
  const key = eraseNote.value;
  if (!key) return null;
  return (
    <p class="notice" role="status">
      {t(key)}{' '}
      <button type="button" class="btn text small" onClick={() => (eraseNote.value = null)}>
        {t('common.close')}
      </button>
    </p>
  );
}

export function App() {
  if (accountGone.value && boot.value === 'ready') return <AccountGone />;
  if (tabState.value !== 'active' && boot.value === 'ready') return <OtherTab unsupported={tabState.value === 'unsupported'} />;
  switch (boot.value) {
    case 'busy':
      return <OtherTab unsupported={tabState.value === 'unsupported'} />;
    case 'onboarding':
      return (
        <>
          <EraseNote />
          {needsLangChoice() ? <LangPicker /> : <Onboarding />}
          <Toasts />
        </>
      );
    case 'locked':
      return <Unlock />;
    case 'ready':
      return (
        <MoveResume>
          <AskRecovery>
            <AskLock>
              <AskInstall>
                <AskNotifications>
                  <Shell />
                </AskNotifications>
              </AskInstall>
            </AskLock>
          </AskRecovery>
        </MoveResume>
      );
    case 'failed':
      return <main class="onboard"><div class="card"><button type="button" class="btn primary" onClick={() => location.reload()}>↻</button></div></main>;
    default:
      return <div class="splash" />;
  }
}
