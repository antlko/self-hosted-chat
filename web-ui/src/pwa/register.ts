import { signal } from '@preact/signals';
import { isBusy } from './busy';
import { createUpdater, type Updater } from './updater';

/** True while a new version is active in the worker but this page still runs the old code; the UI offers "Update". */
export const updateReady = signal(false);

let hadController = false;

const updater: Updater = createUpdater(
  {
    now: Date.now,
    busy: isBusy,
    hidden: () => document.visibilityState === 'hidden',
    reload: () => location.reload(),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    store: (() => {
      try {
        return sessionStorage;
      } catch {
        return undefined;
      }
    })(),
  },
  (v) => {
    updateReady.value = v;
  },
);

/** "Erase this device" unregisters the worker; that must not reload the page half way through the wipe. */
export function suppressUpdateReload(): void {
  updater.stop();
}

interface TT {
  createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): unknown };
}
/** Trusted Types: the script URL goes through a policy that admits only /sw.js. */
function scriptURL(): string {
  const tt = (globalThis as { trustedTypes?: TT }).trustedTypes;
  try {
    const p = tt?.createPolicy('chat-sw', {
      createScriptURL(u) {
        if (u !== '/sw.js') throw new TypeError('unexpected worker url');
        return u;
      },
    });
    if (p) return p.createScriptURL('/sw.js') as string;
  } catch {
    /* policy exists already or unsupported */
  }
  return '/sw.js';
}

/** A worker left waiting by an older build of this app (it had no self-activation): activate it now. */
function activateWaiting(reg: ServiceWorkerRegistration): void {
  if (reg.waiting && navigator.serviceWorker.controller) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
}

export const CHECK_MIN_MS = 60_000;
export const CHECK_EVERY_MS = 30 * 60_000;

/**
 * Registers /sw.js (production only). Safe to call when service workers are unavailable.
 * The new version is looked for at once on every start (the browser also does it on navigation), when the app returns to the foreground
 * (at most every minute), when the network comes back and every 30 min while the page is open. A failed check or a failed install
 * changes nothing and is simply tried again at the next trigger, so a bad deploy followed by a fixed one still reaches every client.
 */
export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return null;
  // a hard reload (Shift-reload) leaves the page without a controller although a worker is active: its first controllerchange is a real update
  hadController = !!navigator.serviceWorker.controller || !!(await navigator.serviceWorker.getRegistration().catch(() => undefined))?.active;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // first install claims the page: not an update. A real update (the worker activated itself) reloads at a safe moment.
    if (!hadController) {
      hadController = true;
      return;
    }
    updater.pending();
  });
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const) document.addEventListener(ev, () => updater.activity(), { passive: true, capture: true });
  try {
    const reg = await navigator.serviceWorker.register(scriptURL() as string, { scope: '/', updateViaCache: 'none' });
    activateWaiting(reg);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed') activateWaiting(reg);
      });
    });
    let last = 0;
    const check = (force?: boolean): void => {
      if (!force && Date.now() - last < CHECK_MIN_MS) return;
      last = Date.now();
      void reg.update().catch(() => undefined);
    };
    check(true);
    document.addEventListener('visibilitychange', () => {
      updater.visibility();
      if (document.visibilityState === 'visible') check();
    });
    window.addEventListener('online', () => check());
    setInterval(() => {
      if (document.visibilityState === 'visible') check(true);
    }, CHECK_EVERY_MS);
    return reg;
  } catch {
    return null;
  }
}

/** The user tapped "Update": reload into the new version now. */
export function applyUpdate(): void {
  updater.now();
}
