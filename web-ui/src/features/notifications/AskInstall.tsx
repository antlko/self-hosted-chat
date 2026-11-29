import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { lsGet, lsSet } from '../../app/storage';
import { installPrompt, promptInstall } from '../../pwa/install';
import { isIOS, isStandalone } from '../../pwa/env';
import { iosLine } from './NotificationsRow';
import { nt } from './strings';

/** localStorage flag: the person has seen the one-time install step (either answer). Never shown twice. */
export const INSTALL_ASKED_KEY = 'install-asked';
/** How long a browser that may deliver `beforeinstallprompt` late is waited for; the app never waits longer. */
export const INSTALL_WAIT_MS = 1500;

function AppIcon() {
  return (
    <svg class="ask-icon" viewBox="0 0 24 24" width="72" height="72" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      <path d="M12 8v6m-3-3 3 3 3-3M10.5 18.5h3" />
    </svg>
  );
}

type Phase = 'check' | 'ios' | 'prompt' | 'done';

/**
 * One-time, full-screen "Install the app" step after sign-in, before the notification question (iOS web push only works from the
 * installed app). Skipped when installed already, answered before, or when this browser offers nothing to install.
 */
export function AskInstall({ children }: { children: ComponentChildren }) {
  const [phase, setPhase] = useState<Phase>(() => (lsGet(INSTALL_ASKED_KEY) || isStandalone() ? 'done' : 'check'));
  const [busy, setBusy] = useState(false);
  const offered = installPrompt.value !== null;

  useEffect(() => {
    if (phase !== 'check') return;
    if (isIOS()) return setPhase('ios');
    if (offered) return setPhase('prompt');
    // Android browsers can deliver the event a moment after load; elsewhere there is nothing to wait for.
    if (!/Android/.test(navigator.userAgent)) return setPhase('done');
    const h = setTimeout(() => setPhase('done'), INSTALL_WAIT_MS);
    return () => clearTimeout(h);
  }, [phase, offered]);

  if (phase === 'done') return <>{children}</>;
  if (phase === 'check') return <div class="splash" />;

  const finish = (): void => {
    lsSet(INSTALL_ASKED_KEY, '1');
    setPhase('done');
  };
  // Runs straight from the tap: prompt() needs the user gesture.
  const install = (): void => {
    if (busy) return;
    setBusy(true);
    void promptInstall().finally(finish);
  };
  return (
    <main class="onboard">
      <div class="card ask-notif" role="group" aria-labelledby="inst-title">
        <AppIcon />
        <h1 id="inst-title">{nt('instTitle')}</h1>
        {phase === 'ios' ? (
          <>
            <p>{iosLine('instIos')}</p>
            <button type="button" class="btn big primary" onClick={finish}>
              {nt('instGot')}
            </button>
          </>
        ) : (
          <>
            <p>{nt('instText')}</p>
            <button type="button" class="btn big primary" disabled={busy} onClick={install}>
              {nt('instBtn')}
            </button>
            <button type="button" class="btn text" disabled={busy} onClick={finish}>
              {nt('instLater')}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
