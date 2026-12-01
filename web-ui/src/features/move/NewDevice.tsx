import { useEffect, useRef, useState } from 'preact/hooks';
import { askLock, formatWait, lockAsked } from '../../app/applock';
import { eraseThisDevice } from '../../app/erase';
import { chooseLang, chooseTheme, type Theme } from '../../app/prefs';
import { boot, clearEntry, engine, onboarded } from '../../app/state';
import { lsSet } from '../../app/storage';
import { toast } from '../../app/toast';
import type { MoveIn, MoveInState } from '../../engine';
import { LANGS, type Lang } from '../../i18n';
import { Qr } from '../../ui/Qr';
import { SasCompare } from './Sas';
import { MOVE_PREF_KEYS, failureText, mv } from './strings';
import './move.css';

/** Applies the carried preferences (only the whitelisted keys, only valid values), then enters the app like a finished registration. */
async function enter(st: MoveInState): Promise<void> {
  const p = st.prefs ?? {};
  for (const k of MOVE_PREF_KEYS) {
    const v = p[k];
    if (!v) continue;
    if (k === 'lang') {
      if ((LANGS as readonly string[]).includes(v)) await chooseLang(v as Lang);
    } else if (k === 'theme') {
      if (v === 'system' || v === 'light' || v === 'dark') chooseTheme(v as Theme);
    } else if (v === '1') lsSet(k, '1');
  }
  clearEntry('/');
  await onboarded();
  askLock.value = !lockAsked();
  boot.value = 'ready';
  if (st.imported === false) toast(mv('partialToast'));
}

/** "Move from another phone" (NEW phone): the QR, the comparison code, the final "continue as". Everything is persisted by the engine, so a reload resumes. */
export function NewDevice({ onBack, onFinished }: { onBack: () => void; onFinished?: () => void }) {
  const [ctl, setCtl] = useState<MoveIn | null>(null);
  const [st, setSt] = useState<MoveInState>({ phase: 'starting' });
  const [now, setNow] = useState(Date.now());
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const entered = useRef(false);

  useEffect(() => {
    let alive = true;
    let cur: MoveIn | undefined;
    let off: (() => void) | undefined;
    setSt({ phase: 'starting' });
    engine.moveIn().then(
      (m) => {
        cur = m;
        if (!alive) return m.dispose();
        setCtl(m);
        setSt(m.state);
        off = m.onChange(setSt);
      },
      () => alive && setSt({ phase: 'failed', reason: 'failed' }),
    );
    return () => {
      alive = false;
      off?.();
      cur?.dispose(); // a persisted move stays resumable
    };
  }, [attempt]);

  useEffect(() => {
    if (st.phase !== 'qr') return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [st.phase]);

  useEffect(() => {
    if (st.phase === 'done' && !entered.current) {
      entered.current = true;
      void enter(st).then(() => onFinished?.());
    }
  }, [st.phase]);

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = (await ctl?.cancel()) ?? 'wiped';
      if (r === 'erase') await eraseThisDevice();
      else onBack();
    } finally {
      setBusy(false);
    }
  };

  if (st.phase === 'failed') {
    return (
      <main class="onboard">
        <div class="card">
          <h1 class="big-msg">{mv('titleNew')}</h1>
          <p class="error" role="alert">
            {failureText(st.reason, 'new')}
          </p>
          {st.erase ? (
            <button type="button" class="btn primary" onClick={() => void eraseThisDevice()}>
              {mv('asNo')}
            </button>
          ) : (
            <>
              <button type="button" class="btn primary" onClick={() => setAttempt((n) => n + 1)}>
                {mv('again')}
              </button>
              <button type="button" class="btn text" onClick={onBack}>
                {mv('back')}
              </button>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <main class="onboard">
      <div class="card">
        {st.phase === 'starting' || st.phase === 'finishing' || st.phase === 'done' ? (
          <p class="muted center" role="status">
            {mv(st.phase === 'starting' ? 'working' : 'finishing')}
          </p>
        ) : st.phase === 'qr' ? (
          <>
            <h1 class="big-msg">{mv('titleNew')}</h1>
            <p>{mv('stepsNew')}</p>
            <Qr text={st.qr ?? ''} label={mv('qr')} />
            <p class="muted move-time" role="timer">
              {mv('expires', { time: formatWait((st.expiresAt ?? now) - now) })}
            </p>
            <p class="muted">{mv('whatNew')}</p>
            <p class="move-link" dir="ltr">
              {st.qr}
            </p>
            <button type="button" class="btn text" disabled={busy} onClick={() => void cancel()}>
              {mv('back')}
            </button>
          </>
        ) : st.phase === 'compare' ? (
          <SasCompare sas={st.sas ?? ''} onMatch={() => void ctl?.confirm()} onDiffer={() => void cancel()} />
        ) : st.phase === 'waiting' ? (
          <>
            <p class="muted" role="status">
              {mv('waitOther')}
            </p>
            <p class="move-sas" dir="ltr">
              {st.sas ? `${st.sas.slice(0, 3)} ${st.sas.slice(3)}` : ''}
            </p>
            <button type="button" class="btn text" disabled={busy} onClick={() => void cancel()}>
              {mv('cancel')}
            </button>
          </>
        ) : (
          <>
            <h1 class="big-msg">{st.name ? mv('asTitle', { name: st.name }) : mv('asTitleNoName')}</h1>
            <p>{mv('asBody', { fp: (st.fingerprint ?? '').slice(0, 16).replace(/(.{4})/g, '$1 ').trim() })}</p>
            {!st.name && <p class="error">{mv('asPartial')}</p>}
            <button type="button" class="btn primary" disabled={busy} onClick={() => ctl && void ctl.accept()}>
              {mv('asGo')}
            </button>
            <button type="button" class="btn text" disabled={busy} onClick={() => void cancel()}>
              {mv('asNo')}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
