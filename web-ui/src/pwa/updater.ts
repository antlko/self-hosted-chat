/**
 * When to reload into a new version that the service worker has already activated (pure policy, injected deps: unit-testable).
 *
 * The worker activates a new build by itself (no page cooperation: a broken page must not be able to block its own fix). The open page
 * still runs the old code, so it reloads at the first safe moment:
 *   - never during a call, a voice recording or a first-run / restore / move flow (`busy`);
 *   - when the app has been in the background for HIDDEN_MS (the user will not see it; the pause lets a draft or send that the page
 *     flushes on `visibilitychange` finish its write);
 *   - otherwise after the user has been idle for IDLE_MS;
 *   - the "Update" button reloads immediately (the user's own decision, even during a call).
 * - right after a cold start, before any input, the page reloads at once (nothing to lose yet): FRESH_MS.
 * A loop guard stops automatic reloads that follow each other within LOOP_MS; the button stays.
 */
export const IDLE_MS = 45_000;
export const LOOP_MS = 30_000;
export const TICK_MS = 5_000;
/** A page this young that the user has not touched yet reloads into the new version immediately. */
export const FRESH_MS = 10_000;
/** The app must stay in the background this long before an automatic reload: drafts and sends in flight finish their writes first. */
export const HIDDEN_MS = 2_000;
export const LOOP_KEY = 'sw-auto-reload';
/** Session-wide cap on automatic reloads (two builds behind one tunnel could alternate): beyond it only the card / bar / button remain. */
export const CAP_KEY = 'sw-auto-reload-log';
export const MAX_AUTO = 3;
export const CAP_MS = 10 * 60_000;

export interface UpdaterDeps {
  now(): number;
  busy(): boolean;
  hidden(): boolean;
  reload(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(h: unknown): void;
  /** sessionStorage-like (survives the reload, not the tab); may be missing or throwing. */
  store?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
}

export interface Updater {
  /** A new worker took over this page: start waiting for the safe moment. */
  pending(): void;
  /** User input or any sign of life: restarts the idle clock. */
  activity(): void;
  /** Visibility changed. */
  visibility(): void;
  /** The user tapped "Update". */
  now(): void;
  /** Stops all timers (the page is going away or the wipe started). */
  stop(): void;
  isPending(): boolean;
}

export function createUpdater(d: UpdaterDeps, onPending: (v: boolean) => void = () => undefined): Updater {
  let waiting = false;
  let stopped = false;
  const born = d.now();
  let lastActivity = born;
  let touched = false;
  let timer: unknown = null;
  let hiddenAt: number | null = null; // set by visibility() or, for a page that started hidden, by pending()
  let hiddenTimer: unknown = null;

  const lastAuto = (): number => {
    try {
      return Number(d.store?.getItem(LOOP_KEY) ?? 0) || 0;
    } catch {
      return 0;
    }
  };
  const memLog: number[] = []; // in-memory twin of the stored log (the store may be missing or throwing)
  const recentAuto = (): number[] => {
    let stored: number[] = [];
    try {
      const j = JSON.parse(d.store?.getItem(CAP_KEY) ?? '[]') as unknown;
      if (Array.isArray(j)) stored = j.filter((x): x is number => typeof x === 'number');
    } catch {
      /* unreadable: only the in-memory log */
    }
    return [...new Set([...stored, ...memLog])].filter((t) => d.now() - t < CAP_MS);
  };
  const go = (auto: boolean): void => {
    if (stopped) return;
    if (auto) {
      const log = [...recentAuto(), d.now()].slice(-MAX_AUTO);
      memLog.push(d.now());
      try {
        d.store?.setItem(CAP_KEY, JSON.stringify(log));
      } catch {
        /* ignore */
      }
      try {
        d.store?.setItem(LOOP_KEY, String(d.now()));
      } catch {
        /* private mode: no guard, one reload per controllerchange anyway */
      }
    }
    stopped = true;
    if (timer !== null) d.clearTimer(timer);
    if (hiddenTimer !== null) d.clearTimer(hiddenTimer);
    d.reload();
  };
  const check = (): void => {
    if (!waiting || stopped) return;
    if (d.now() - lastAuto() < LOOP_MS) return; // looks like a loop: leave it to the button
    if (recentAuto().length >= MAX_AUTO) return; // too many automatic reloads lately: leave it to the card / button
    if (d.busy()) return;
    const background = d.hidden() && hiddenAt !== null && d.now() - hiddenAt >= HIDDEN_MS;
    if (background || d.now() - lastActivity >= IDLE_MS || (!touched && d.now() - born < FRESH_MS)) go(true);
  };
  const arm = (): void => {
    if (timer !== null || stopped) return;
    const tick = (): void => {
      timer = null;
      check();
      if (waiting && !stopped) timer = d.setTimer(tick, TICK_MS);
    };
    timer = d.setTimer(tick, TICK_MS);
  };

  return {
    pending() {
      if (stopped) return;
      if (!waiting) {
        waiting = true;
        onPending(true);
      }
      arm();
      if (d.hidden()) {
        hiddenAt ??= d.now();
        hiddenTimer ??= d.setTimer(() => {
          hiddenTimer = null;
          check();
        }, HIDDEN_MS);
      }
      check();
    },
    activity() {
      touched = true;
      lastActivity = d.now();
    },
    visibility() {
      if (hiddenTimer !== null) {
        d.clearTimer(hiddenTimer);
        hiddenTimer = null;
      }
      if (d.hidden()) {
        hiddenAt = d.now();
        if (waiting && !stopped) {
          hiddenTimer = d.setTimer(() => {
            hiddenTimer = null;
            check();
          }, HIDDEN_MS);
        }
      } else {
        hiddenAt = null;
        check();
      }
    },
    now() {
      go(false);
    },
    stop() {
      stopped = true;
      waiting = false;
      if (timer !== null) d.clearTimer(timer);
      if (hiddenTimer !== null) d.clearTimer(hiddenTimer);
      timer = null;
      hiddenTimer = null;
    },
    isPending: () => waiting && !stopped,
  };
}
