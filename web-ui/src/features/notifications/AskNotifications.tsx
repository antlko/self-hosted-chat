import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { lsGet, lsSet } from '../../app/storage';
import { toast } from '../../app/toast';
import { enablePush, PushServerError, readState } from '../../pwa/push';
import { Toasts } from '../../ui/Toasts';
import { nt } from './strings';

/** localStorage flag: the person has seen the one-time notification question (either answer). Never asked twice. */
export const ASKED_KEY = 'notif-asked';

function BellIcon() {
  return (
    <svg class="ask-icon" viewBox="0 0 24 24" width="72" height="72" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </svg>
  );
}

/**
 * One-time, full-screen question shown before the chat list: "Turn on notifications?". Only when they can actually be turned on
 * (readState() === 'off'): blocked / unsupported / unavailable / already on / iOS-in-a-tab (hint stays in Settings) show nothing.
 * Children (the app) render as soon as the question is not needed.
 */
export function AskNotifications({ children }: { children: ComponentChildren }) {
  const [phase, setPhase] = useState<'check' | 'ask' | 'done'>(() => (lsGet(ASKED_KEY) ? 'done' : 'check'));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (phase !== 'check') return;
    let live = true;
    readState()
      .then((s) => live && setPhase(s === 'off' ? 'ask' : 'done'))
      .catch(() => live && setPhase('done'));
    return () => {
      live = false;
    };
  }, [phase]);

  if (phase === 'done') return <>{children}</>;
  if (phase === 'check') return <div class="splash" />;

  const finish = (): void => {
    lsSet(ASKED_KEY, '1');
    setPhase('done');
  };
  // Runs straight from the tap: enablePush() asks the browser for permission before its first await.
  const turnOn = (): void => {
    if (busy) return;
    setBusy(true);
    enablePush()
      .catch((e) => {
        if (e instanceof PushServerError) toast(nt('error'));
      })
      .finally(finish);
  };
  return (
    <>
      <main class="onboard">
        <div class="card ask-notif" role="group" aria-labelledby="ask-title">
          <BellIcon />
          <h1 id="ask-title">{nt('askTitle')}</h1>
          <p>{nt('askText')}</p>
          <button type="button" class="btn big primary" disabled={busy} onClick={turnOn}>
            {nt('askOn')}
          </button>
          <button type="button" class="btn text" disabled={busy} onClick={finish}>
            {nt('askLater')}
          </button>
        </div>
      </main>
      <Toasts />
    </>
  );
}
