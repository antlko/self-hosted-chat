import { signal } from '@preact/signals';

/** True while a new version is installed and waiting; the UI offers "Update". */
export const updateReady = signal(false);

let waiting: ServiceWorker | null = null;
let hadController = false;
let reloading = false;

/** "Erase this device" unregisters the worker; that must not reload the page half way through the wipe. */
export function suppressUpdateReload(): void {
  reloading = true;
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

function track(reg: ServiceWorkerRegistration): void {
  const check = (): void => {
    if (reg.waiting && navigator.serviceWorker.controller) {
      waiting = reg.waiting;
      updateReady.value = true;
    }
  };
  check();
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    w?.addEventListener('statechange', () => {
      if (w.state === 'installed') check();
    });
  });
}

/** Registers /sw.js (production only). Safe to call when service workers are unavailable. */
export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return null;
  hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // first install claims the page: not an update. A real update (we asked for it) reloads once into the new version.
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  try {
    const reg = await navigator.serviceWorker.register(scriptURL() as string, { scope: '/', updateViaCache: 'none' });
    track(reg);
    // long-lived sessions: look for a new version when the app comes back to the foreground (at most hourly)
    let last = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - last > 3_600_000) {
        last = Date.now();
        void reg.update().catch(() => undefined);
      }
    });
    return reg;
  } catch {
    return null;
  }
}

/** The user tapped "Update": activate the waiting worker; controllerchange reloads. */
export function applyUpdate(): void {
  waiting?.postMessage({ type: 'SKIP_WAITING' });
}
