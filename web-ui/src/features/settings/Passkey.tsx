import { useEffect, useState } from 'preact/hooks';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { EngineError, type LockKind } from '../../engine';
import { t } from '../../i18n';
import { Hint } from '../../ui/Hint';
import { IconChevron, IconTrash } from '../../ui/Icons';
import { PassSecret, problemText, VerifyPin } from './AppLock';
import { pk } from './strings';
import { Pad, Tile } from './ui';

/** The passkey glyph: a head and a key. */
export const IconPasskey = (p: preact.JSX.IntrinsicElements['svg']) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon" {...p}>
    <circle cx="9" cy="8" r="4" />
    <path d="M3 20a6 6 0 0 1 8-5.5M17 14v7M17 17h3M17 20h2" />
  </svg>
);

export type PasskeySupport = 'yes' | 'no' | 'unknown';
/** The hold on the key lasts 120 s in the engine; we start over a little before that. */
const HOLD_MS = 115_000;

/** Reads the support once; a missing method or a failure counts as "try it". */
export function usePasskeySupport(): PasskeySupport | null {
  const [s, setS] = useState<PasskeySupport | null>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => engine.passkeySupport())
      .then((v) => live && setS(v), () => live && setS('unknown'));
    return () => {
      live = false;
    };
  }, []);
  return s;
}

const code = (e: unknown): string | undefined => (e instanceof EngineError ? e.code : undefined);

/** The row in the App lock group: Passkey, with the honest hint beside it (outside the button, like a switch row). */
export function PasskeyRow({ enrolled, support, needLock, onOpen }: { enrolled: boolean; support: PasskeySupport | null; needLock?: 'off' | 'pin'; onOpen: () => void }) {
  const blocked = support === 'no';
  const why = blocked ? engine.passkeyProbeReason() : '';
  // a passkey needs a passphrase lock: with no lock, or a PIN, the row shows why it is off (an already enrolled passkey stays removable via the PIN row)
  const off = needLock === 'off' || (needLock === 'pin' && !enrolled);
  return (
    <div class="srow-wrap">
      <button type="button" class="srow" disabled={blocked || off} onClick={onOpen}>
        <Tile icon={IconPasskey} tone="blue" />
        <span class="srow-main">
          <span class="srow-label">{pk('row')}</span>
          <span class={`srow-sub${blocked || off ? ' pk-warn' : ''}`}>{off ? pk(needLock === 'pin' ? 'needPassPin' : 'needPass') : blocked ? `${pk('unsupported')}${why ? ` (${why})` : ''}` : pk('sub')}</span>
        </span>
        {enrolled && <span class="srow-val">{pk('on')}</span>}
        <IconChevron class="srow-chev" />
      </button>
      <Hint>{pk('hint')}</Hint>
    </div>
  );
}

type Step = 'manage' | 'verify' | 'create' | 'remove';

/** Passkey screens: manage (when enrolled) -> verify the current secret -> create (the tap that calls the authenticator) / confirm removal. */
export function PasskeyFlow({ enrolled, current, onClose }: { enrolled: boolean; current: LockKind; onClose: () => void }) {
  const [step, setStep] = useState<Step>(enrolled ? 'manage' : 'verify');
  const [note, setNote] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // the engine drops its hold after 120 s: start over from the secret
  useEffect(() => {
    if (step !== 'create') return;
    const id = setTimeout(() => {
      setNote(pk('expired'));
      setMsg('');
      setStep('verify');
    }, HOLD_MS);
    return () => clearTimeout(id);
  }, [step]);

  const cancel = (
    <button type="button" class="btn text" onClick={onClose}>
      {t('common.cancel')}
    </button>
  );
  const begin = async (secret: string): Promise<void> => {
    await engine.beginPasskeyEnroll(secret);
    setNote('');
    setMsg('');
    setStep('create');
  };
  const fail = (e: unknown): string => (code(e) === 'PASSKEY_UNSUPPORTED' ? pk('unsupported') : problemText(e, current));

  if (step === 'manage') {
    return (
      <Pad class="stack pk-screen">
        <h3 class="pk-title">{pk('row')}</h3>
        <p class="pk-body">{pk('manageBody')}</p>
        <p class="pk-body">{pk('hint')}</p>
        <button type="button" class="btn secondary" onClick={() => { setNote(''); setStep('verify'); }}>
          {pk('replace')}
        </button>
        <button type="button" class="btn danger" onClick={() => setStep('remove')}>
          {pk('remove')}
        </button>
        {cancel}
      </Pad>
    );
  }
  if (step === 'remove') {
    const remove = () => {
      if (busy) return;
      setBusy(true);
      engine
        .removePasskey()
        .then(() => {
          toast(pk('removed'));
          onClose();
        })
        .catch(() => {
          setMsg(t('on.err.generic'));
          setBusy(false);
        });
    };
    return (
      <Pad class="stack pk-screen">
        <h3 class="pk-title">{pk('remove')}</h3>
        <p class="pk-body" role="alert">
          {pk('removeAsk')}
        </p>
        {msg && <p class="error" role="alert">{msg}</p>}
        <button type="button" class="btn danger" disabled={busy} onClick={remove}>
          <IconTrash /> {pk('removeYes')}
        </button>
        {cancel}
      </Pad>
    );
  }
  if (step === 'verify') {
    return (
      <Pad class="stack pk-screen">
        {note && <p class="pk-msg" role="status">{note}</p>}
        {current === 'pin' ? (
          <VerifyPin onSecret={begin} onFail={fail} />
        ) : (
          <PassSecret label={t('lock.pass')} placeholder={t('lock.pass')} autocomplete="current-password" autofocus submitLabel={t('common.continue')} onSubmit={begin} onFail={fail} />
        )}
        {cancel}
      </Pad>
    );
  }
  // create: the click handler calls the engine directly (Safari wants the authenticator call inside the user's tap)
  const create = () => {
    if (busy) return;
    const job = engine.finishPasskeyEnroll();
    setBusy(true);
    setMsg('');
    job.then(
      () => {
        toast(pk('added'));
        onClose();
      },
      (e: unknown) => {
        setBusy(false);
        const c = code(e);
        if (c === 'PASSKEY_CANCELLED') return setMsg(pk('cancelled')); // the hold is kept: the same button retries
        if (c === 'PASSKEY_UNSUPPORTED') {
          setNote(`${pk('unsupported')}${e instanceof Error && e.message ? ` (${e.message})` : ''}`);
        } else {
          setNote(pk('failed'));
        }
        setStep('verify');
      },
    );
  };
  return (
    <Pad class="stack pk-screen">
      <h3 class="pk-title">{pk('createTitle')}</h3>
      <p class="pk-body">{pk('createBody')}</p>
      <p class="pk-body">{pk('hint')}</p>
      {msg && <p class="pk-msg" role="status">{msg}</p>}
      <button type="button" class="btn primary" disabled={busy} onClick={create}>
        {pk('create')}
      </button>
      {cancel}
    </Pad>
  );
}
