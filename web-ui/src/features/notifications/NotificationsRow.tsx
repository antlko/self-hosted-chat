import { useEffect, useState } from 'preact/hooks';
import { toast } from '../../app/toast';
import { disablePush, enablePush, PushServerError, readState, type PushState } from '../../pwa/push';
import { nt } from './strings';

function ShareIcon() {
  return (
    <svg class="share-hint" viewBox="0 0 24 24" width="16" height="16" aria-label="Share" role="img" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 3v12M8 7l4-4 4 4M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" />
    </svg>
  );
}

export function iosLine(key: 'ios' | 'instIos' = 'ios'): preact.ComponentChildren {
  const [a, b] = nt(key).split('{icon}');
  return (
    <>
      {a}
      <ShareIcon />
      {b}
    </>
  );
}

/** One switch. States: off / on / blocked by the browser / iOS needs install / not available. */
export function NotificationsRow() {
  const [state, setState] = useState<PushState | 'loading'>('loading');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void readState().then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  if (state === 'ios-install') {
    return (
      <section>
        <h4 class="section">{nt('title')}</h4>
        <p class="notif-hint" data-state="ios-install">{iosLine()}</p>
      </section>
    );
  }
  const on = state === 'on';
  const disabled = busy || state === 'loading' || state === 'blocked' || state === 'unsupported' || state === 'unavailable';
  const hint = state === 'blocked' ? nt('blocked') : state === 'unsupported' || state === 'unavailable' ? nt('unavailable') : '';

  // Runs straight from the tap: enablePush() asks for permission before its first await.
  const toggle = (): void => {
    if (disabled) return;
    setBusy(true);
    const job = on ? disablePush() : enablePush();
    job
      .then(setState)
      .catch((e) => {
        if (e instanceof PushServerError) toast(nt('error'));
        void readState().then(setState);
      })
      .finally(() => setBusy(false));
  };

  return (
    <section>
      <h4 class="section">{nt('title')}</h4>
      <div class="notif-row">
        <span id="notif-label">{nt('title')}</span>
        <button type="button" role="switch" class="notif-switch" aria-labelledby="notif-label" aria-checked={on} disabled={disabled} data-state={state} onClick={toggle}>
          <span class="knob" />
        </button>
      </div>
      {hint && <p class="notif-hint" data-state={state}>{hint}</p>}
    </section>
  );
}
