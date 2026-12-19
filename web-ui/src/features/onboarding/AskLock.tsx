import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { askLock, finishAskLock } from '../../app/applock';
import { appLock, engine } from '../../app/state';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { PassSecret, PinSetup, problemText } from '../settings/AppLock';

/**
 * One-time, skippable step right after registration: "Protect this app" (PIN / passphrase / Not now). Never shown again, never blocks:
 * a reload or "Not now" just ends it. Settings keeps the same choices.
 */
export function AskLock({ children }: { children: ComponentChildren }) {
  const [mode, setMode] = useState<'choose' | 'pin' | 'pass'>('choose');
  if (!askLock.value || appLock.value.enabled) return <>{children}</>;
  const skip = finishAskLock;
  const save = (kind: 'pin' | 'passphrase') => async (secret: string) => {
    await engine.enableAppLock(secret, { kind });
    appLock.value = { enabled: true };
    finishAskLock();
    toast(t('lock.protect.done'));
  };
  const fail = (e: unknown) => problemText(e, 'passphrase');
  return (
    <main class="onboard">
      <div class="card ask-lock" role="group" aria-labelledby="ask-lock-title">
        <h2 id="ask-lock-title" class="big-msg">
          {t('lock.protect.title')}
        </h2>
        {mode === 'choose' && (
          <>
            <p>{t('lock.protect.body')}</p>
            <button type="button" class="btn primary" onClick={() => setMode('pin')}>
              {t('pin.set')}
            </button>
            <p class="set-hint">{t('lock.pin.hint')}</p>
            <button type="button" class="btn secondary" onClick={() => setMode('pass')}>
              {t('lock.set')}
            </button>
            <button type="button" class="btn text" onClick={skip}>
              {t('lock.protect.skip')}
            </button>
          </>
        )}
        {mode === 'pin' && <PinSetup onDone={save('pin')} onFail={fail} />}
        {mode === 'pass' && <PassSecret label={t('lock.new')} placeholder={t('lock.new')} autocomplete="new-password" hint autofocus submitLabel={t('common.save')} onSubmit={save('passphrase')} onFail={fail} />}
        {mode !== 'choose' && (
          <button type="button" class="btn text" onClick={() => setMode('choose')}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </main>
  );
}
