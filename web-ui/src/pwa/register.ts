import { signal } from '@preact/signals';
import { isBusy } from './busy';
import { onAnnounced, serverBuild } from '../api/serverBuild';
import { isForceUpdate } from '../sw/force';
import { checkForUpdate, type CheckResult } from './checker';
import { createUpdater, type Updater } from './updater';
import { APP_BUILD, fetchServerBuild } from './version';

/** True while a new version is active in the worker but this page still runs the old code; the UI offers "Update". */
export const updateReady = signal(false);
/**
 * True when /version.json says a newer build exists but this device's worker would not move to it (an old sw.js is being served by a
 * cache in front of the server): the UI then offers a hard reset instead of the normal reload.
 */
export const updateStale = signal(false);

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
export const HARD_KEY = 'sw-hard-reset';
export const HARD_PUSH_KEY = 'sw-hard-reset-push';
/** One hard reset per this long: a cache that keeps serving the old build must not turn it into a reload loop. */
export const HARD_GUARD_MS = 10 * 60_000;

let registration: ServiceWorkerRegistration | null = null;
/** The newest build id seen from the server (announced in `welcome` or read from /version.json). */
let knownBuild = '';
/** In-memory twin of the sessionStorage guard (storage may be unavailable). */
const resetAt = new Map<string, number>();

const session = (): Storage | undefined => {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The registration, also when registerSW() has not finished yet (`ready` resolves once a worker is active). */
async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (registration) return registration;
  if (!navigator.serviceWorker) return null;
  return Promise.race([navigator.serviceWorker.ready, sleep(3000).then(() => null)]).catch(() => null);
}

/** Asks the active worker which app build it belongs to; null when it is an older worker that does not answer. */
function workerBuild(reg: ServiceWorkerRegistration | null): Promise<string | null> {
  const w = reg?.active;
  if (!w) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 1500);
    ch.port1.onmessage = (e: MessageEvent<{ build?: unknown }>) => {
      clearTimeout(timer);
      resolve(typeof e.data?.build === 'string' ? e.data.build : null);
    };
    try {
      w.postMessage({ type: 'GET_BUILD' }, [ch.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

let inflight: Promise<CheckResult> | null = null;

/**
 * Looks for a newer build now: asks the server (/version.json, uncached), asks the browser for a new sw.js, and if the worker does not
 * move within ~10 s sets `updateStale` (the UI then offers the hard reset). Concurrent calls share one run.
 */
export function checkNow(): Promise<CheckResult> {
  inflight ??= (async () => {
    const reg = registration ?? (await activeRegistration()); // no await when known: the browser's check starts synchronously
    const r = await checkForUpdate({
      build: APP_BUILD,
      serverBuild: async () => {
        // /version.json is the fresh truth when reachable (it also catches a rollback after an old announcement); the live
        // connection's announcement is the fallback when it cannot be read. An announcement equal to ours says nothing.
        const said = serverBuild.peek();
        const b = (await fetchServerBuild()) ?? (said && said !== APP_BUILD ? said : null);
        if (b) knownBuild = b;
        return b;
      },
      hasWorker: () => !!reg,
      update: async () => {
        await reg?.update();
      },
      pending: () => updater.isPending(),
      waitPending: (ms) =>
        new Promise<boolean>((resolve) => {
          const until = Date.now() + ms;
          const poll = (): void => {
            if (updater.isPending()) resolve(true);
            else if (Date.now() >= until) resolve(false);
            else setTimeout(poll, 200);
          };
          poll();
        }),
      workerBuild: () => workerBuild(reg),
      markReady: () => updater.pending(),
    });
    updateStale.value = r === 'stale';
    return r;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Why a hard reset was not done (or null when it started: the page is reloading). */
export type HardResetOutcome = 'started' | 'guarded';

/**
 * Last resort when the worker cannot reach the new build (or there is none: then a reload through a new URL): unregister the worker(s), delete the Cache Storage and reload once.
 * Sessions, keys, the local database and app-lock settings live in cookies / IndexedDB / localStorage, which this does not touch.
 * The push subscription belongs to the worker registration and goes with it; it is re-created after the reload (restorePushAfterReset).
 * Guarded: at most one per HARD_GUARD_MS (sessionStorage), so a cache that still serves the old build cannot cause a loop.
 */
export async function hardReset(): Promise<HardResetOutcome> {
  const st = session();
  const key = knownBuild || 'unknown';
  let last = resetAt.get(key) ?? 0;
  try {
    const [b, t] = (st?.getItem(HARD_KEY) ?? '').split(':');
    if (b === key) last = Math.max(last, Number(t) || 0);
  } catch {
    /* no storage: only the in-memory guard */
  }
  if (Date.now() - last < HARD_GUARD_MS) return 'guarded';
  resetAt.set(key, Date.now());
  try {
    st?.setItem(HARD_KEY, `${key}:${Date.now()}`);
  } catch {
    /* ignore */
  }
  updater.stop();
  const bounded = <T>(p: Promise<T>): Promise<T | undefined> => Promise.race([p, sleep(3000).then(() => undefined)]).catch(() => undefined);
  let worker = false;
  try {
    const regs = navigator.serviceWorker ? ((await bounded(navigator.serviceWorker.getRegistrations())) ?? []) : [];
    worker = regs.length > 0;
    try {
      if (regs.some((r) => r.active) && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const had = await bounded(Promise.all(regs.map((r) => r.pushManager?.getSubscription())));
        if (had?.some(Boolean)) st?.setItem(HARD_PUSH_KEY, '1');
      }
    } catch {
      /* ignore */
    }
    await bounded(Promise.all(regs.map((r) => r.unregister())));
    if (typeof caches !== 'undefined') await bounded(caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))));
  } finally {
    if (worker || !BUST_TOKEN.test(knownBuild.slice(0, 16))) location.reload();
    else {
      // no worker: the page may come from the browser's HTTP cache or an edge; a new URL forces a fresh document (the query is removed again at start)
      const u = new URL(location.href);
      u.searchParams.set(BUST_PARAM, knownBuild.slice(0, 16));
      location.replace(u.toString());
    }
  }
  return 'started';
}

export const BUST_PARAM = 'v';
/** What a build id may look like in the URL (the same check sets and removes the query). */
const BUST_TOKEN = /^[A-Za-z0-9._-]{1,16}$/;

/** At start: removes the cache-busting query a reset added (keeps the path and hash). */
export function cleanupBustQuery(): void {
  try {
    const u = new URL(location.href);
    if (!u.searchParams.has(BUST_PARAM) || !BUST_TOKEN.test(u.searchParams.get(BUST_PARAM) ?? '')) return;
    u.searchParams.delete(BUST_PARAM);
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);
  } catch {
    /* ignore */
  }
}

/**
 * The live connection announces the server's build (`welcome.build`, every (re)connect). A different one runs the same flow as the
 * /version.json probe, and works with no service worker at all (then the offer is a cache-busting reload). Not while already known.
 */
export function watchAnnouncedBuild(): void {
  if (APP_BUILD === 'dev') return;
  onAnnounced((b) => {
    knownBuild = b;
    if (b === APP_BUILD || updater.isPending() || updateStale.peek()) return;
    void checkNow();
  });
}

/** Attempts at re-creating the push subscription after a hard reset (the flag survives a failed attempt for one more start). */
const PUSH_RESTORE_TRIES = 2;

/**
 * After a hard reset the push subscription is gone with the old registration. True while an attempt should be made (permission is
 * already granted: no prompt); counts the attempt, so a subscription that keeps failing is given up after PUSH_RESTORE_TRIES starts.
 * Call `pushRestored()` when it worked.
 */
export function takePushRestore(): boolean {
  const st = session();
  try {
    const n = Number(st?.getItem(HARD_PUSH_KEY) ?? 0) || 0;
    if (n < 1) return false;
    if (n > PUSH_RESTORE_TRIES) {
      st?.removeItem(HARD_PUSH_KEY);
      return false;
    }
    st?.setItem(HARD_PUSH_KEY, String(n + 1));
    return true;
  } catch {
    return false;
  }
}

export function pushRestored(): void {
  try {
    session()?.removeItem(HARD_PUSH_KEY);
  } catch {
    /* ignore */
  }
}

/** A call (ringing .. reconnecting) is running: even the user's own update waits (the call screen lives in the calls chunk). */
async function callActive(): Promise<boolean> {
  try {
    const m = await import('../features/calls/core');
    const p = m.callState.peek().phase;
    return p !== 'idle' && p !== 'ended';
  } catch {
    return false;
  }
}

/**
 * Registers /sw.js (production only). Safe to call when service workers are unavailable.
 * The new version is looked for at once on every start (the browser also does it on navigation), whenever the app comes back
 * (visibilitychange / pageshow / focus / resume / online, at most every minute), and every 30 min while the page is open. Each look is
 * two-fold: the browser's own sw.js check, and a direct ask of /version.json (see checkNow) that also catches a worker the browser
 * never noticed. A failed check changes nothing and is tried again at the next trigger (a failure does not start the minute), so a bad
 * deploy followed by a fixed one still reaches every client.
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
    updateStale.value = false;
    updater.pending();
  });
  // FORCE_UPDATE=on: the new worker says a new build took over (also reaches a page that missed `controllerchange`): the same safe path
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    if (isForceUpdate(e.data, APP_BUILD) && APP_BUILD !== 'dev') {
      updateStale.value = false;
      updater.pending();
    }
  });
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel'] as const) document.addEventListener(ev, () => updater.activity(), { passive: true, capture: true });
  try {
    const reg = await navigator.serviceWorker.register(scriptURL() as string, { scope: '/', updateViaCache: 'none' });
    registration = reg;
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
      void checkNow().then(
        (r) => {
          if (r === 'offline') last = 0; // the network may not be up yet (resume): the next trigger, e.g. `online`, must not wait a minute
        },
        () => (last = 0),
      );
    };
    check(true);
    const back = (): void => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', () => {
      updater.visibility();
      back();
    });
    // a phone page restored from the back-forward cache or thawed after freezing does not always get a visibilitychange
    window.addEventListener('pageshow', back);
    window.addEventListener('focus', back);
    document.addEventListener('resume', back);
    window.addEventListener('online', () => check());
    setInterval(() => {
      if (document.visibilityState === 'visible') check(true);
    }, CHECK_EVERY_MS);
    return reg;
  } catch {
    return null;
  }
}

/** 'started': reloading; 'call': a call is active, nothing done; 'none': no new version is known (any more), nothing done. */
export type ApplyOutcome = 'started' | 'call' | 'none';

/**
 * The user tapped "Update": reload into the new version now (the user's own decision, over every busy probe except an active call).
 * When the worker never moved (updateStale) this is the hard reset; a guarded reset (one per 10 min) reports 'none'.
 */
export async function applyUpdate(): Promise<ApplyOutcome> {
  if (!updater.isPending() && !updateStale.peek()) return 'none';
  if (await callActive()) return 'call';
  if (updater.isPending()) {
    updater.now();
    return 'started';
  }
  return (await hardReset()) === 'started' ? 'started' : 'none';
}
