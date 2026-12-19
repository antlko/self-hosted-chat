import { useEffect, useState } from 'preact/hooks';
import { formatWait, lockFailure } from '../../app/applock';
import { appLock, engine } from '../../app/state';
import { EngineError, type LockKind, pinProblem } from '../../engine';
import { t } from '../../i18n';
import { Hint } from '../../ui/Hint';
import { IconEyeOff, IconKey, IconLock, IconRefresh } from '../../ui/Icons';
import { PinPad } from '../../ui/PinPad';
import { PasskeyFlow, PasskeyRow, usePasskeySupport } from './Passkey';
import { pk } from './strings';
import { Pad, Row, SwitchRow, Tile } from './ui';

type Action = 'set' | 'change' | 'switch' | 'off';
const other = (k: LockKind): LockKind => (k === 'pin' ? 'passphrase' : 'pin');

/** Text for a failed lock call: wrong secret, throttled, trivial PIN, or a generic failure. `current` = the kind being verified. */
export function problemText(e: unknown, current: LockKind): string {
  const f = lockFailure(e);
  if (f?.kind === 'wrong') return t(current === 'pin' ? 'pin.wrong' : 'lock.wrong');
  if (f) return t('lock.wait', { time: formatWait(f.until - Date.now()) });
  if (e instanceof EngineError && e.code === 'BAD_ARGUMENT' && e.data?.reason === 'trivial') return t('pin.trivial');
  if (e instanceof EngineError && e.code === 'BAD_ARGUMENT') {
    if (e.data?.reason === 'pass-short') return pk('passShort');
    if (e.data?.reason === 'pass-common' || e.data?.reason === 'pass-repeat') return pk('passWeak');
    if (e.data?.reason === 'needs-passphrase') return pk('passkeyPin');
  }
  return t('on.err.generic');
}

/** Two steps: choose a PIN, then enter it again. Mismatch and trivial PINs say so and start over. */
export function PinSetup({ onDone, onFail }: { onDone: (pin: string) => Promise<void>; onFail: (e: unknown) => string }) {
  const [first, setFirst] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const complete = async (p: string): Promise<boolean | void> => {
    if (first === null) {
      if (pinProblem(p)) {
        setMsg(t('pin.trivial'));
        return false;
      }
      setMsg('');
      setFirst(p);
      return;
    }
    if (p !== first) {
      setFirst(null);
      setMsg(t('pin.mismatch'));
      return false;
    }
    try {
      await onDone(p);
    } catch (e) {
      setFirst(null);
      setMsg(onFail(e));
      return false;
    }
  };
  return (
    <div class="stack pin-setup">
      <p class="field-label" id="pin-step">
        {t(first === null ? 'pin.new' : 'pin.confirm')}
      </p>
      <PinPad onComplete={complete} />
      {msg && (
        <p class="error" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}

export function PassSecret({ label, placeholder, autocomplete, autofocus, submitLabel, onSubmit, onFail, hint }: { hint?: boolean; label: string; placeholder: string; autocomplete: string; autofocus?: boolean; submitLabel: string; onSubmit: (s: string) => Promise<void>; onFail: (e: unknown) => string }) {
  const [v, setV] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      class="stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !v) return;
        setBusy(true);
        setErr('');
        onSubmit(v).catch((x) => setErr(onFail(x))).finally(() => setBusy(false));
      }}
    >
      <input class="input" type="password" autocomplete={autocomplete} aria-label={label} placeholder={placeholder} autofocus={autofocus} value={v} onInput={(e) => setV((e.target as HTMLInputElement).value)} />
      {hint && <p class="sg-note">{pk('passMin')}</p>}
      {err && <p class="error" role="alert">{err}</p>}
      <button type="submit" class="btn primary" disabled={busy || !v}>
        {submitLabel}
      </button>
    </form>
  );
}

function EraseToggle() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    engine.lockStatus().then((s) => live && setOn(s.eraseAfter10), () => live && setOn(false));
    return () => {
      live = false;
    };
  }, []);
  const flip = () => {
    if (on === null || busy) return;
    const next = !on;
    setBusy(true);
    engine.setEraseAfterFailures(next).then(() => setOn(next), () => undefined).finally(() => setBusy(false));
  };
  return <SwitchRow label={t('lock.erase.title')} on={on === true} disabled={on === null || busy} onToggle={flip} hint={t('lock.erase.warn')} hintId="erase10-hint" />;
}

/** Settings > App lock: Set PIN / Set passphrase, or Change / Switch / Turn off / Lock now + "erase after 10 wrong attempts". */
export function AppLock() {
  const enabled = appLock.value.enabled;
  const current: LockKind = engine.appLockKind ?? 'passphrase';
  const [action, setAction] = useState<Action | null>(null);
  const [pick, setPick] = useState<LockKind>('pin'); // action 'set': which kind was chosen
  const [phase, setPhase] = useState<'verify' | 'new'>('verify');
  const [old, setOld] = useState('');
  const [passkey, setPasskey] = useState(false); // the passkey screens are open
  const support = usePasskeySupport();
  const reset = () => {
    setAction(null);
    setPhase('verify');
    setOld('');
  };
  const start = (a: Action, k?: LockKind) => {
    setAction(a);
    if (k) setPick(k);
    setPhase(a === 'set' ? 'new' : 'verify');
    setOld('');
  };
  const cancel = (
    <button type="button" class="btn text" onClick={reset}>
      {t('common.cancel')}
    </button>
  );

  if (enabled && passkey) return <PasskeyFlow enrolled={engine.appLockPasskey === true} current={current} onClose={() => setPasskey(false)} />;
  if (action) {
    const target: LockKind = action === 'set' ? pick : action === 'switch' ? other(current) : current;
    const done = (on: boolean) => {
      appLock.value = { enabled: on };
      reset();
    };
    // the current secret first (through the throttle), whichever kind it is
    if (phase === 'verify') {
      const verified = async (secret: string): Promise<void> => {
        if (action === 'off') {
          await engine.disableAppLock(secret);
          return done(false);
        }
        await engine.verifyAppLock(secret);
        setOld(secret);
        setPhase('new');
      };
      const fail = (e: unknown) => problemText(e, current);
      return (
        <Pad class="stack">
          {current === 'pin' ? (
            <VerifyPin onSecret={verified} onFail={fail} />
          ) : (
            <PassSecret label={t('lock.pass')} placeholder={t('lock.pass')} autocomplete="current-password" autofocus submitLabel={t('common.continue')} onSubmit={verified} onFail={fail} />
          )}
          {cancel}
        </Pad>
      );
    }
    const save = async (secret: string): Promise<void> => {
      if (action === 'set') await engine.enableAppLock(secret, { kind: target });
      else await engine.changeAppLock(old, secret, target);
      done(true);
    };
    const fail = (e: unknown) => problemText(e, current);
    return (
      <Pad class="stack">
        {target === 'pin' ? <PinSetup onDone={save} onFail={fail} /> : <PassSecret label={t('lock.new')} placeholder={t('lock.new')} autocomplete="new-password" hint autofocus submitLabel={t('common.save')} onSubmit={save} onFail={fail} />}
        {cancel}
      </Pad>
    );
  }
  const head = (
    <div class="srow static">
      <Tile icon={IconLock} tone="green" />
      <span class="srow-main">
        <span class="srow-label">{t('lock.title')}</span>
      </span>
      <Hint>{t('lock.desc')}</Hint>
    </div>
  );
  if (!enabled) {
    return (
      <>
        {head}
        <Row label={t('pin.set')} chevron onClick={() => start('set', 'pin')} />
        <Row label={t('lock.set')} chevron onClick={() => start('set', 'passphrase')} />
        <p class="sg-note">{t('lock.pin.hint')}</p>
        <PasskeyRow enrolled={false} support={support} needLock="off" onOpen={() => undefined} />
      </>
    );
  }
  return (
    <>
      {head}
      <Row icon={IconKey} tone="blue" label={t(current === 'pin' ? 'pin.change' : 'lock.change')} chevron onClick={() => start('change')} />
      <Row icon={IconRefresh} tone="blue" label={t(current === 'pin' ? 'lock.switch.pass' : 'lock.switch.pin')} chevron onClick={() => start('switch')} />
      <PasskeyRow enrolled={engine.appLockPasskey === true} support={support} needLock={current === 'pin' ? 'pin' : undefined} onOpen={() => setPasskey(true)} />
      <Row icon={IconLock} tone="orange" label={t('lock.now')} onClick={() => void engine.lock()} />
      <EraseToggle />
      <Row icon={IconEyeOff} tone="red" danger label={t('lock.off')} onClick={() => start('off')} />
    </>
  );
}

/** The CURRENT PIN, asked on the pad; a wrong or throttled answer shakes the dots and says why. */
export function VerifyPin({ onSecret, onFail }: { onSecret: (pin: string) => Promise<void>; onFail: (e: unknown) => string }) {
  const [msg, setMsg] = useState('');
  return (
    <div class="stack pin-setup">
      <p class="field-label">{t('pin.current')}</p>
      <PinPad
        onComplete={async (p) => {
          setMsg('');
          try {
            await onSecret(p);
          } catch (e) {
            setMsg(onFail(e));
            return false;
          }
        }}
      />
      {msg && (
        <p class="error" role="alert">
          {msg}
        </p>
      )}
    </div>
  );
}
