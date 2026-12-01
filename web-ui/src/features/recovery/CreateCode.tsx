import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { setUnconfirmedCode } from '../../app/recovery';
import { engine } from '../../app/state';
import { toast } from '../../app/toast';
import { normalizeCode } from '../../crypto/recovery';
import { EngineError } from '../../engine';
import { t } from '../../i18n';
import { copyText } from '../chats/InviteActions';
import { PassSecret, VerifyPin, problemText } from '../settings/AppLock';
import { createMessage } from './messages';

/**
 * Creates (or replaces) the recovery code and shows it ONCE. With an app lock the lock secret is asked first (verified by the engine
 * through the wrong-attempt throttle). The screen cannot be finished before the user retypes the LAST group of the code.
 * `onDone` = confirmed; `onCancel` = discarded (the code is deleted on the server again).
 */
export function CreateCode({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const kind = engine.appLockEnabled ? (engine.appLockKind ?? 'passphrase') : null;
  const [code, setCode] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const started = useRef(false);
  const alive = useRef(true);
  useLayoutEffect(() => () => void (alive.current = false), []); // layout effects are registered at commit: no window in which a fast exit is missed

  const create = async (secret?: string): Promise<void> => {
    // the server keeps the code from the PUT on, before anyone has seen it: remember that until it is confirmed or deleted
    setUnconfirmedCode(true);
    let r: { code: string };
    try {
      r = await engine.createRecovery(secret);
    } catch (e) {
      // refused before anything was stored (wrong lock secret, throttled, bad argument): the earlier state stands
      if (e instanceof EngineError && (e.code === 'WRONG_PASSPHRASE' || e.code === 'LOCK_THROTTLED' || e.code === 'BAD_ARGUMENT')) setUnconfirmedCode(false);
      throw e;
    }
    if (!alive.current) {
      // the user left while the request was in flight: nobody will ever see this code
      void engine.deleteRecovery().then(() => setUnconfirmedCode(false), () => undefined);
      return;
    }
    setCode(r.code);
  };
  useEffect(() => {
    if (kind || started.current) return;
    started.current = true;
    create().catch((e) => setProblem(createMessage(e)));
  }, []);

  if (code) return <Show code={code} onDone={onDone} onCancel={onCancel} />;
  if (kind) {
    const fail = (e: unknown): string => (e instanceof EngineError && (e.code === 'WRONG_PASSPHRASE' || e.code === 'LOCK_THROTTLED') ? problemText(e, kind) : createMessage(e));
    return (
      <div class="stack">
        {kind === 'pin' ? (
          <VerifyPin onSecret={create} onFail={fail} />
        ) : (
          <PassSecret label={t('lock.pass')} placeholder={t('lock.pass')} autocomplete="current-password" autofocus submitLabel={t('common.continue')} onSubmit={create} onFail={fail} />
        )}
        <button type="button" class="btn text" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    );
  }
  return (
    <div class="stack">
      {problem ? (
        <p class="error" role="alert">
          {problem}
        </p>
      ) : (
        <p class="muted" role="status">
          {t('common.loading')}
        </p>
      )}
      {problem && (
        <button type="button" class="btn text" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      )}
    </div>
  );
}

function Show({ code, onDone, onCancel }: { code: string; onDone: () => void; onCancel: () => void }) {
  const groups = code.split(' ');
  const last = normalizeCode(groups[groups.length - 1]!);
  const [typed, setTyped] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useMemo(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    return URL.createObjectURL(new Blob([t('rec.file', { code })], { type: 'text/plain' }));
  }, [code]);
  useEffect(() => () => void (file && URL.revokeObjectURL(file)), [file]);
  const finished = useRef(false); // confirmed or discarded: leaving is then fine
  useLayoutEffect(
    () => () => {
      if (finished.current) return;
      void engine.deleteRecovery().then(() => setUnconfirmedCode(false), () => undefined); // best effort; the marker stays if this fails
    },
    [],
  );
  const ok = normalizeCode(typed) === last;
  const wrong = normalizeCode(typed).length >= last.length && !ok;
  const discard = async () => {
    setBusy(true);
    finished.current = true;
    await engine.deleteRecovery().then(() => setUnconfirmedCode(false), () => undefined);
    onCancel();
  };
  return (
    <div class="stack rec-show" role="group" aria-labelledby="rec-show-title">
      <h3 id="rec-show-title">{t('rec.show.title')}</h3>
      <p class="set-hint">{t('rec.show.warn')}</p>
      <div class="rec-code" dir="ltr">
        {groups.map((g, i) => (
          <span key={i} class="rec-group">
            {g}
          </span>
        ))}
      </div>
      <div class="stack">
        <button
          type="button"
          class="btn secondary"
          onClick={() =>
            void copyText(code).then((c) => {
              if (c) {
                setCopied(true);
                toast(t('common.copied'));
              }
            })
          }
        >
          {copied ? t('common.copied') : t('rec.copy')}
        </button>
        {file && (
          <a class="btn secondary" href={file} download="recovery-code.txt">
            {t('rec.save')}
          </a>
        )}
      </div>
      <label class="field-label" for="rec-last">
        {t('rec.confirm.label')}
      </label>
      <input
        id="rec-last"
        class="input rec-input"
        type="text"
        dir="ltr"
        autocomplete="off"
        autocapitalize="characters"
        spellcheck={false}
        maxLength={9}
        value={typed}
        onInput={(e) => setTyped((e.target as HTMLInputElement).value.toUpperCase())}
      />
      {wrong && (
        <p class="error" role="alert">
          {t('rec.confirm.wrong')}
        </p>
      )}
      <button
        type="button"
        class="btn primary"
        disabled={!ok || busy}
        onClick={() => {
          finished.current = true;
          setUnconfirmedCode(false);
          toast(t('rec.saved'));
          onDone();
        }}
      >
        {t('rec.confirm.done')}
      </button>
      <button type="button" class="btn text" disabled={busy} onClick={() => void discard()}>
        {t('rec.discard')}
      </button>
    </div>
  );
}
