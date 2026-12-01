import { useState } from 'preact/hooks';
import { offerRecovery } from '../../app/recovery';
import { t } from '../../i18n';
import { CreateCode } from './CreateCode';

/** One-time, skippable step right after a restore: "Your code was used. Create a new one now?" Never blocks, never shown twice. */
export function AskRecoveryScreen() {
  const via = offerRecovery.value;
  const [creating, setCreating] = useState(false);
  if (!via) return null;
  const end = () => (offerRecovery.value = null);
  return (
    <main class="onboard">
      <div class="card ask-lock" role="group" aria-labelledby="ask-rec-title">
        {creating ? (
          <CreateCode onDone={end} onCancel={end} />
        ) : (
          <>
            <h2 id="ask-rec-title" class="big-msg">
              {t(via === 'code' ? 'rec.ask.code.title' : 'rec.ask.link.title')}
            </h2>
            <p>{t(via === 'code' ? 'rec.ask.code.body' : 'rec.ask.link.body')}</p>
            <button type="button" class="btn primary" onClick={() => setCreating(true)}>
              {t('rec.create')}
            </button>
            <button type="button" class="btn text" onClick={end}>
              {t('rec.ask.skip')}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
