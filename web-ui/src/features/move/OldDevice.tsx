import { useEffect, useRef, useState } from 'preact/hooks';
import { lockFailure } from '../../app/applock';
import { eraseThisDevice } from '../../app/erase';
import { engine } from '../../app/state';
import { lsGet } from '../../app/storage';
import { EngineError, type MoveOut, type MoveOutState, type MoveReadiness } from '../../engine';
import { Lazy } from '../../ui/Lazy';
import { SasCompare } from './Sas';
import { MOVE_PREF_KEYS, failureText, mv } from './strings';
import './move.css';
import '../settings/settings.css';

type Stage = 'loading' | 'checks' | 'lock' | 'warn' | 'scan' | 'offering' | 'compare' | 'waiting' | 'moved' | 'error';

/** Looks like a move link: cheap synchronous test for the camera loop (the real validation is `decodeQr`). */
const MOVE_LINK = /\/m\/?#[A-Za-z0-9_-]{20,}$/;

function prefs(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of MOVE_PREF_KEYS) {
    const v = lsGet(k);
    if (v) out[k] = v;
  }
  return out;
}

/**
 * Settings > "Move to another device" (OLD phone). Checks -> lock secret -> strong confirmation -> scan -> compare the codes -> moved.
 * The phone is erased as soon as the server committed the move (see engine/move/old.ts for what happens on every failure).
 */
export function OldDevice({ onClose }: { onClose: () => void }) {
  const [ctl, setCtl] = useState<MoveOut | null>(null);
  const [stage, setStage] = useState<Stage>('loading');
  const [ready, setReady] = useState<MoveReadiness | null>(null);
  const [secret, setSecret] = useState('');
  const [msg, setMsg] = useState('');
  const [sas, setSas] = useState('');
  const [reason, setReason] = useState<string | undefined>();
  const [paste, setPaste] = useState('');
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const live = useRef<MoveOut | null>(null);

  useEffect(() => {
    let alive = true;
    setStage('loading');
    setMsg('');
    engine.moveOut().then(
      (c) => {
        live.current = c;
        const apply = (s: MoveOutState) => {
          if (s.sas) setSas(s.sas);
          if (s.phase === 'compare') setStage('compare');
          else if (s.phase === 'waiting' || s.phase === 'committing') setStage('waiting');
          else if (s.phase === 'moved') {
            setStage('moved');
            void eraseThisDevice(); // the account lives on the new phone now: nothing of it may stay here
          } else if (s.phase === 'failed') {
            setReason(s.reason);
            setStage('error');
          }
        };
        c.onChange(apply); // stays subscribed until the move ends: an erase after "moved" must not depend on this screen being open
        if (!alive) return void c.reject();
        setCtl(c);
        setReady(c.readiness());
        setStage('checks');
      },
      (e: unknown) => {
        setReason(e instanceof EngineError && e.code === 'LOCKED' ? 'not-ready' : 'failed');
        setStage('error');
      },
    );
    return () => {
      alive = false;
      const c = live.current;
      if (c && (c.state.phase === 'compare' || c.state.phase === 'waiting')) void c.reject(); // closing the screen is "cancel"
    };
  }, [attempt]);

  const ok = !!ready && ready.online && ready.caughtUp && ready.outboxEmpty;
  const recheck = () => ctl && setReady(ctl.readiness());

  const start = async (lockSecret?: string) => {
    if (!ctl || busy) return;
    setBusy(true);
    setMsg('');
    try {
      await ctl.start(lockSecret);
      setStage('warn');
    } catch (e) {
      const f = lockFailure(e);
      if (f) setMsg(mv(f.kind === 'throttled' ? 'lockWait' : 'lockWrong'));
      else {
        recheck();
        setStage('checks');
      }
    } finally {
      setBusy(false);
    }
  };

  const offer = async (text: string) => {
    if (!ctl) return;
    setScanning(false);
    setMsg('');
    setStage('offering');
    try {
      await ctl.offer(text);
    } catch (e) {
      if (e instanceof EngineError && e.code === 'MOVE_FAILED' && e.data?.reason === 'bad-qr') {
        setMsg(failureText('bad-qr', 'old'));
        setStage('scan'); // the move itself did not fail: scan the right code
      } // every other failure arrives as the 'failed' state
    }
  };

  const differ = () => void ctl?.reject();
  const match = () => ctl && void ctl.confirm(prefs()).catch(() => undefined);

  if (stage === 'loading' || stage === 'offering') return <p class="muted center pad">{mv('working')}</p>;

  if (stage === 'error') {
    return (
      <>
        <h1 class="big-msg">{mv('titleOld')}</h1>
        <p class="error" role="alert">
          {failureText(reason, 'old')}
        </p>
        <div class="stack">
          <button type="button" class="btn primary" onClick={() => setAttempt((n) => n + 1)}>
            {mv('again')}
          </button>
          <button type="button" class="btn text" onClick={onClose}>
            {mv('close')}
          </button>
        </div>
      </>
    );
  }

  if (stage === 'moved') {
    return (
      <p class="big-msg" role="status">
        {mv('movedOld')}
      </p>
    );
  }

  if (stage === 'compare' || stage === 'waiting') {
    return (
      <>
        {stage === 'waiting' && <p class="muted" role="status">{mv('waitOther')}</p>}
        <SasCompare sas={sas} matchDisabled={stage === 'waiting'} onMatch={match} onDiffer={differ} />
      </>
    );
  }

  if (stage === 'warn') {
    return (
      <>
        <h1 class="big-msg">{mv('warnTitle')}</h1>
        <p class="error" role="alert">
          {mv('warn')}
        </p>
        <div class="stack">
          <button type="button" class="btn primary" onClick={() => setStage('scan')}>
            {mv('cont')}
          </button>
          <button type="button" class="btn text" onClick={onClose}>
            {mv('cancel')}
          </button>
        </div>
      </>
    );
  }

  if (stage === 'scan') {
    return (
      <>
        <h1 class="big-msg">{mv('titleOld')}</h1>
        <p class="muted">{mv('scanNote')}</p>
        {msg && (
          <p class="error" role="alert">
            {msg}
          </p>
        )}
        <div class="stack">
          <button type="button" class="btn primary" onClick={() => setScanning(true)}>
            {mv('scan')}
          </button>
          <form
            class="stack"
            onSubmit={(ev) => {
              ev.preventDefault();
              void offer(paste);
            }}
          >
            <label class="field-label" for="move-paste">
              {mv('pasteLabel')}
            </label>
            <input id="move-paste" class="input" type="text" dir="ltr" autocomplete="off" autocapitalize="off" spellcheck={false} value={paste} onInput={(ev) => setPaste((ev.target as HTMLInputElement).value)} />
            <button type="submit" class="btn secondary" disabled={!paste.trim()}>
              {mv('pasteUse')}
            </button>
          </form>
          <button type="button" class="btn text" onClick={onClose}>
            {mv('cancel')}
          </button>
        </div>
        {scanning && (
          <Lazy
            load={() => import('../onboarding/Scan')}
            pick={(m) => m.Scan}
            notText={mv('scanNot')}
            onText={(raw: string) => {
              if (!MOVE_LINK.test(raw.trim())) return false;
              void offer(raw);
              return true;
            }}
            onClose={() => setScanning(false)}
          />
        )}
      </>
    );
  }

  if (stage === 'lock') {
    const pin = engine.appLockKind === 'pin';
    return (
      <form
        class="stack"
        onSubmit={(ev) => {
          ev.preventDefault();
          void start(secret);
        }}
      >
        <h1 class="big-msg">{mv('titleOld')}</h1>
        <label class="field-label" for="move-lock">
          {mv('lockAsk')}
        </label>
        <input id="move-lock" class="input" type="password" autocomplete="off" autofocus inputMode={pin ? 'numeric' : 'text'} value={secret} disabled={busy} onInput={(ev) => setSecret((ev.target as HTMLInputElement).value)} />
        {msg && (
          <p class="error" role="alert">
            {msg}
          </p>
        )}
        <button type="submit" class="btn primary" disabled={busy || !secret}>
          {mv('cont')}
        </button>
        <button type="button" class="btn text" onClick={onClose}>
          {mv('cancel')}
        </button>
      </form>
    );
  }

  // checks
  return (
    <>
      <h1 class="big-msg">{mv('titleOld')}</h1>
      <p>{mv('what')}</p>
      <h4 class="section">{mv('checks')}</h4>
      <ul class="move-checks">
        <li class={ready?.online ? 'yes' : 'no'}>{(ready?.online ? '✓ ' : '✗ ') + mv('chkOnline')}</li>
        <li class={ready?.caughtUp ? 'yes' : 'no'}>{(ready?.caughtUp ? '✓ ' : '✗ ') + mv('chkSynced')}</li>
        <li class={ready?.outboxEmpty ? 'yes' : 'no'}>{(ready?.outboxEmpty ? '✓ ' : '✗ ') + mv('chkOutbox')}</li>
      </ul>
      {!ok && ready && (
        <p class="error" role="alert">
          {mv(!ready.online ? 'fixOffline' : !ready.caughtUp ? 'fixSyncing' : 'fixOutbox')}
        </p>
      )}
      <div class="stack">
        {ok ? (
          <button type="button" class="btn primary" disabled={busy} onClick={() => (ready?.lock ? setStage('lock') : void start())}>
            {mv('cont')}
          </button>
        ) : (
          <button type="button" class="btn primary" onClick={recheck}>
            {mv('recheck')}
          </button>
        )}
        <button type="button" class="btn text" onClick={onClose}>
          {mv('cancel')}
        </button>
      </div>
    </>
  );
}
