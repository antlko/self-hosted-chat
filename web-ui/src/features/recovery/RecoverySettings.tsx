import { useEffect, useState } from 'preact/hooks';
import { setUnconfirmedCode, unconfirmedCode } from '../../app/recovery';
import { engine } from '../../app/state';
import { dateOf } from '../../app/format';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { CreateCode } from './CreateCode';
import { createMessage } from './messages';
import { Hint } from '../../ui/Hint';

type Status = 'loading' | 'error' | { exists: false } | { exists: true; createdAt: number };

/** Settings > Recovery code: status, Create / Replace / Delete. Optional by design: nothing here is ever required. */
export function RecoverySettings() {
  const [st, setSt] = useState<Status>('loading');
  const [mode, setMode] = useState<'idle' | 'create' | 'delete'>('idle');
  const [msg, setMsg] = useState('');
  const load = () => {
    Promise.resolve()
      .then(() => engine.recoveryStatus())
      .then(
        (r) => {
          if (!r.exists) setUnconfirmedCode(false);
          setSt(r);
        },
        () => setSt('error'),
      );
  };
  useEffect(load, []);
  const exists = typeof st === 'object' && st.exists;
  const done = () => {
    setMode('idle');
    setMsg('');
    load();
  };
  const del = async () => {
    try {
      await engine.deleteRecovery();
      setUnconfirmedCode(false);
      toast(t('rec.deleted'));
      done();
    } catch (e) {
      setMsg(createMessage(e));
    }
  };
  return (
    <section>
      <h4 class="section">
        {t('rec.title')}
        <Hint>{t('rec.desc')}</Hint>
      </h4>
      {mode === 'create' ? (
        <CreateCode onDone={done} onCancel={done} />
      ) : mode === 'delete' ? (
        <div class="stack">
          <p>{t('rec.delete.ask')}</p>
          <button type="button" class="btn danger" onClick={() => void del()}>
            {t('rec.delete.yes')}
          </button>
          <button type="button" class="btn text" onClick={() => setMode('idle')}>
            {t('common.cancel')}
          </button>
          {msg && (
            <p class="error" role="alert">
              {msg}
            </p>
          )}
        </div>
      ) : (
        <div class="stack">
          {st === 'loading' ? null : st === 'error' ? (
            <p class="muted">{t('rec.err.offline')}</p>
          ) : (
            <p class="rec-status" role="status">
              {st.exists ? (unconfirmedCode() ? t('rec.unconfirmed') : t('rec.created', { date: st.createdAt ? dateOf(st.createdAt) : '' })) : t('rec.none')}
            </p>
          )}
          {st !== 'loading' && st !== 'error' && (
            <button type="button" class="btn secondary" onClick={() => setMode('create')}>
              {t(exists ? 'rec.replace' : 'rec.create')}
            </button>
          )}
          {exists && (
            <button type="button" class="btn secondary danger-text" onClick={() => setMode('delete')}>
              {t('rec.delete')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
