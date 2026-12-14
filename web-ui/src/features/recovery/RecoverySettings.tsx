import { useEffect, useState } from 'preact/hooks';
import { setUnconfirmedCode, unconfirmedCode } from '../../app/recovery';
import { engine } from '../../app/state';
import { dateOf } from '../../app/format';
import { toast } from '../../app/toast';
import { t } from '../../i18n';
import { CreateCode } from './CreateCode';
import { createMessage } from './messages';
import { Hint } from '../../ui/Hint';
import { IconKey } from '../../ui/Icons';
import { Pad, Row, Tile } from '../settings/ui';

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
  const head = (
    <div class="srow static">
      <Tile icon={IconKey} tone="orange" />
      <span class="srow-main">
        <span class="srow-label">{t('rec.title')}</span>
        {mode === 'idle' && st !== 'loading' && (st === 'error' ? <span class="srow-sub muted">{t('rec.err.offline')}</span> : (
          <span class="srow-sub rec-status" role="status">
            {st.exists ? (unconfirmedCode() ? t('rec.unconfirmed') : t('rec.created', { date: st.createdAt ? dateOf(st.createdAt) : '' })) : t('rec.none')}
          </span>
        ))}
      </span>
      <Hint>{t('rec.desc')}</Hint>
    </div>
  );
  if (mode === 'create') {
    return (
      <>
        {head}
        <Pad>
          <CreateCode onDone={done} onCancel={done} />
        </Pad>
      </>
    );
  }
  if (mode === 'delete') {
    return (
      <>
        {head}
        <Pad class="stack">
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
        </Pad>
      </>
    );
  }
  return (
    <>
      {head}
      {st !== 'loading' && st !== 'error' && <Row label={t(exists ? 'rec.replace' : 'rec.create')} chevron onClick={() => setMode('create')} />}
      {exists && <Row danger label={t('rec.delete')} onClick={() => setMode('delete')} />}
    </>
  );
}
