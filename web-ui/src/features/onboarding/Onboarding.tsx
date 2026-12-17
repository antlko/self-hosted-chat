import { useEffect, useRef, useState } from 'preact/hooks';
import { askLock, lockAsked } from '../../app/applock';
import { boot, clearEntry, engine, entry, onboarded, type Entry } from '../../app/state';
import { navigate, chatPath } from '../../app/router';
import { EngineError } from '../../engine';
import { t } from '../../i18n';
import { Lazy } from '../../ui/Lazy';
import { Landing, SelfHostLink } from './Landing';
import { sc } from './scanStrings';

/** Accepts a full invite/setup/restore link or a bare invite code. */
export function parseLinkInput(raw: string): Entry | null {
  const s = raw.trim();
  if (!s) return null;
  const hashAt = s.indexOf('#');
  if (hashAt >= 0) {
    let frag: string;
    try {
      frag = decodeURIComponent(s.slice(hashAt + 1)).trim();
    } catch {
      return null; // garbled percent-encoding (a damaged QR / link): "not an invite link", never an exception
    }
    if (!frag) return null;
    const before = s.slice(0, hashAt);
    if (/\/setup\/?$/.test(before)) return { kind: 'setup', value: frag };
    if (/\/r\/?$/.test(before)) return { kind: 'restore', value: frag };
    return { kind: 'invite', value: frag };
  }
  if (/^[A-Za-z0-9_-]{64}$/.test(s)) return { kind: 'invite', value: s };
  return null;
}

/** Camera + QR button icon (kept here: the button is in the first chunk, the scanner itself is lazy). */
export const IconScan = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false" class="icon">
    <path d="M4 8V6a2 2 0 012-2h2M16 4h2a2 2 0 012 2v2M20 16v2a2 2 0 01-2 2h-2M8 20H6a2 2 0 01-2-2v-2M4 12h16" />
  </svg>
);
export const cameraSupported = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

type Step = 'home' | 'invite' | 'open' | 'closed';
type Err = { msg: string; action: 'another' | 'reset' | 'retry' } | null;

export function errorFor(e: unknown): NonNullable<Err> {
  if (e instanceof EngineError) {
    switch (e.code) {
      case 'INVITE_FP_MISMATCH':
        return { msg: t('on.err.fp'), action: 'reset' };
      case 'INVITE_INVALID':
      case 'BAD_INVITE':
      case 'ALREADY_MEMBER':
        return { msg: t('on.err.invite'), action: 'another' };
      case 'REGISTRATION_REJECTED':
        switch (e.data?.code) {
          case 'users_limit':
            return { msg: t('on.err.full'), action: 'retry' };
          case 'invalid_setup_token': // a newer one was printed at the last server start, or an admin already exists
            return { msg: t('on.err.setup'), action: 'another' };
          case 'invite_invalid':
            return { msg: t('on.err.invite'), action: 'another' };
          case 'invite_required':
            return { msg: t('on.err.needInvite'), action: 'another' };
        }
        return { msg: t('on.err.closed'), action: 'another' };
      case 'OFFLINE':
        return { msg: t('on.err.network'), action: 'retry' };
    }
  }
  return { msg: t('on.err.generic'), action: 'retry' };
}

export function Onboarding() {
  const e = entry.value;
  const [name, setName] = useState('');
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Err>(null);
  const [linkErr, setLinkErr] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [moving, setMoving] = useState(false);
  const [step, setStep] = useState<Step>('home');
  const [checking, setChecking] = useState(false);
  const [homeErr, setHomeErr] = useState<string | null>(null);
  const scanBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void engine.movePending().then((p) => p && setMoving(true)); // a reload during "Move from another phone" resumes it
  }, []);

  // Early check of an invite link: bad / expired / forged links fail before asking for a name.
  useEffect(() => {
    setErr(null);
    if (e.kind !== 'invite') return;
    let live = true;
    engine.previewInvite(e.value).catch((x: unknown) => live && setErr(errorFor(x)));
    return () => {
      live = false;
    };
  }, [e.kind, e.value]);

  const start = async (ev: Event) => {
    ev.preventDefault();
    if (busy) return;
    const displayName = name.trim();
    if (!displayName) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await engine.onboard(e.kind === 'setup' ? { setupToken: e.value, displayName } : e.kind === 'none' ? { open: true, displayName } : { inviteCode: e.value, displayName });
      clearEntry(r.chatId ? chatPath(r.chatId) : '/');
      await onboarded();
      askLock.value = !lockAsked(); // one skippable "Protect this app" step before the chat list
      boot.value = 'ready';
    } catch (x) {
      setErr(errorFor(x));
    } finally {
      setBusy(false);
    }
  };

  const submitLink = (ev: Event) => {
    ev.preventDefault();
    const p = parseLinkInput(link);
    if (!p) {
      setLinkErr(true);
      return;
    }
    setLinkErr(false);
    entry.value = p;
  };

  /** "Start": ask the server how it takes new people and show the matching step. */
  const begin = async () => {
    if (checking) return;
    setChecking(true);
    setHomeErr(null);
    try {
      setStep(await engine.registrationMode());
    } catch (x) {
      setHomeErr(errorFor(x).msg);
    } finally {
      setChecking(false);
    }
  };

  const resetEntry = () => {
    setStep('home');
    setErr(null);
    setLink('');
    entry.value = { kind: 'none', value: '' };
    history.replaceState({ depth: 0 }, '', '/');
    navigate('/', { replace: true });
  };

  if (e.kind === 'invalid') {
    return (
      <main class="onboard">
        <div class="card">
          <p class="error big-msg" role="alert">
            {t('on.err.link')}
          </p>
          <button type="button" class="btn primary" onClick={resetEntry}>
            {t('on.another')}
          </button>
        </div>
      </main>
    );
  }

  if (err && (err.action === 'another' || err.action === 'reset')) {
    return (
      <main class="onboard">
        <div class="card">
          <p class="error big-msg" role="alert">
            {err.msg}
          </p>
          <button type="button" class="btn primary" onClick={resetEntry}>
            {err.action === 'reset' ? t('on.reset') : t('on.another')}
          </button>
        </div>
      </main>
    );
  }

  if (e.kind === 'restore') return <Lazy load={() => import('../recovery/Restore')} pick={(m) => m.RestoreWithLink} token={e.value} onBack={resetEntry} />;
  if (restoring) return <Lazy load={() => import('../recovery/Restore')} pick={(m) => m.RestoreWithCode} onBack={() => setRestoring(false)} />;
  if (moving) return <Lazy load={() => import('../move/NewDevice')} pick={(m) => m.NewDevice} onBack={() => setMoving(false)} />;

  if (e.kind === 'none' && step === 'home') return <Landing onStart={() => void begin()} busy={checking} err={homeErr} onRestore={() => setRestoring(true)} onMove={() => setMoving(true)} />;

  if (e.kind === 'none' && step === 'closed') {
    return (
      <main class="onboard">
        <div class="card lp-card">
          <h2>{t('lp.closed.title')}</h2>
          <p class="lp-text">{t('lp.closed.text')}</p>
          <button type="button" class="btn primary" onClick={resetEntry}>
            {t('common.back')}
          </button>
          <SelfHostLink />
        </div>
      </main>
    );
  }

  if (e.kind === 'none' && step === 'invite') {
    return (
      <main class="onboard">
        <form class="card lp-card" onSubmit={submitLink}>
          <h2>{t('lp.invite.title')}</h2>
          <p class="lp-text">{t('lp.invite.text')}</p>
          <label class="field-label" for="link">
            {t('on.link')}
          </label>
          <input id="link" class="input" type="text" inputMode="url" autocomplete="off" autocapitalize="off" spellcheck={false} autofocus value={link} onInput={(ev) => setLink((ev.target as HTMLInputElement).value)} />
          {linkErr && (
            <p class="error" role="alert">
              {t('on.err.link')}
            </p>
          )}
          {cameraSupported() && (
            <button type="button" class="btn secondary" ref={scanBtn} onClick={() => setScanning(true)}>
              <IconScan />
              {sc('btn')}
            </button>
          )}
          <button type="submit" class="btn primary" disabled={!link.trim()}>
            {t('common.continue')}
          </button>
          <button type="button" class="btn text" onClick={resetEntry}>
            {t('common.back')}
          </button>
          <SelfHostLink />
        </form>
        {scanning && (
          <Lazy
            load={() => import('./Scan')}
            pick={(m) => m.Scan}
            onEntry={(p: Entry) => {
              setScanning(false);
              setLinkErr(false);
              entry.value = p;
            }}
            onClose={() => {
              setScanning(false);
              scanBtn.current?.focus();
            }}
          />
        )}
      </main>
    );
  }

  return (
    <main class="onboard">
      <form class={e.kind === 'none' ? 'card lp-card' : 'card'} onSubmit={start}>
        {e.kind === 'none' && (
          <>
            <h2>{t('lp.open.title')}</h2>
            <p class="lp-text">{t('lp.open.text')}</p>
          </>
        )}
        <label class="field-label" for="name">
          {t('on.name')}
        </label>
        <input id="name" class="input" type="text" autocomplete="given-name" maxLength={60} autofocus value={name} onInput={(ev) => setName((ev.target as HTMLInputElement).value)} />
        {err && (
          <p class="error" role="alert">
            {err.msg}
          </p>
        )}
        <button type="submit" class="btn primary" disabled={busy || !name.trim()}>
          {err ? t('common.retry') : t('common.start')}
        </button>
        {e.kind === 'none' && (
          <button type="button" class="btn text" onClick={resetEntry}>
            {t('common.back')}
          </button>
        )}
      </form>
    </main>
  );
}
