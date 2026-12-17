import { LangPicker, needsLangChoice } from './features/onboarding/LangPicker';
import { Lazy } from './ui/Lazy';
import { AskLock } from './features/onboarding/AskLock';
import { AskRecovery } from './features/recovery/Gate';
import { MoveResume } from './features/move/Gate';
import { AskInstall } from './features/notifications/AskInstall';
import { AskNotifications } from './features/notifications/AskNotifications';
import { Shell } from './app/Shell';
import { Toasts } from './ui/Toasts';
import { eraseNote } from './app/eraseNote';
import { accountGone, boot, bootError, tabState } from './app/state';
import { path } from './app/router';
import { t } from './i18n';

// module-level loaders (stable identity: Lazy / prefetch cache the chunk per function)
const loadAccountGone = () => import('./features/onboarding/AccountGone');
const loadUnlock = () => import('./features/onboarding/Unlock');
const loadMain = () => import('./features/onboarding/MainPage');
const loadOnboarding = () => import('./features/onboarding/Onboarding');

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
  // /main: the project's landing page, also for people who already have an account (no private data on it, so it shows while the app is locked too)
  if (path.value === '/main' && (boot.value === 'ready' || boot.value === 'locked')) return <Lazy key="main" load={loadMain} pick={(m) => m.MainPage} />;
  if (accountGone.value && boot.value === 'ready') return <Lazy key="gone" load={loadAccountGone} pick={(m) => m.AccountGone} />;
  if (tabState.value !== 'active' && boot.value === 'ready') return <Lazy key="other" load={loadUnlock} pick={(m) => m.OtherTab} unsupported={tabState.value === 'unsupported'} />;
  switch (boot.value) {
    case 'busy':
      return <Lazy key="other" load={loadUnlock} pick={(m) => m.OtherTab} unsupported={tabState.value === 'unsupported'} />;
    case 'onboarding':
      return (
        <>
          <EraseNote />
          {needsLangChoice() ? <LangPicker /> : <Lazy key="onboarding" load={loadOnboarding} pick={(m) => m.Onboarding} />}
          <Toasts />
        </>
      );
    case 'locked':
      return <Lazy key="unlock" load={loadUnlock} pick={(m) => m.Unlock} />;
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
      return (
        <main class="onboard">
          <div class="card">
            {/* no IndexedDB (Safari Lockdown Mode, a private window): say how to fix it instead of an error code */}
            {bootError.value.includes('IndexedDB') ? (
              <>
                <h1 class="big-msg">{t('boot.noStore.title')}</h1>
                <p role="alert">{t('boot.noStore.body')}</p>
              </>
            ) : (
              bootError.value && <p class="muted move-link" dir="ltr" role="alert">{bootError.value}</p>
            )}
            <button type="button" class="btn primary" onClick={() => location.reload()}>↻</button>
          </div>
        </main>
      );
    default:
      return <div class="splash" />;
  }
}
