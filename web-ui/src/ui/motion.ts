/**
 * Motion helpers shared by the UI (ADR-014, docs/UX.md "Motion and tokens"):
 *  - reducedMotion(): the one copy of the media query,
 *  - usePresence(): mount / enter / exit / unmount of a surface that animates out (unmount on animationend, fallback timer),
 *  - prefetch / prefetchIdle / intentProps: warm a lazy chunk before the user needs it (see ui/Lazy.tsx, which reads the same cache).
 */
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';

export const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Length of the opacity-only swap that replaces a move under reduced motion (`--dur-xs` in styles/base.css). */
export const RM_FADE_MS = 120;
/** Slack added to the expected animation length before the fallback timer gives up waiting for `animationend`. */
const FALLBACK_SLACK_MS = 80;
/** Upper bound for an enter animation (the longest token is `--dur` 260 ms plus the slack). */
const ENTER_FALLBACK_MS = 400;

export type Phase = 'enter' | 'open' | 'exit';

export interface Presence {
  /** Render the surface while true (it stays true while the exit animation runs). */
  mounted: boolean;
  /** Put on the surface as `data-phase`; CSS keys the enter / exit keyframes off it. */
  phase: Phase;
  /** Attach to the ONE element whose animation decides when the surface is done (events of its children are ignored). */
  onAnimationEnd: (e: Event) => void;
}

/**
 * A surface that must stay in the DOM while it animates out. `open` true: mounted, phase 'enter' (then 'open' when the enter animation ends);
 * `open` false: phase 'exit' and unmounted when the element's animation ends, or after `exitMs` + 80 ms when no animationend arrives
 * (no animation, display:none, tests). Under reduced motion the exit is the 120 ms opacity fade, so the timer shrinks accordingly.
 * Re-opening during the exit cancels it.
 */
export function usePresence(open: boolean, exitMs: number): Presence {
  const [exiting, setExiting] = useState(false);
  const [entered, setEntered] = useState(false);
  const wasOpen = useRef(open); // `open` of the last committed render: tells "just closed" apart from "was never open"
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const stop = (): void => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };

  useLayoutEffect(() => {
    stop();
    if (open) {
      setExiting(false);
      setEntered(false);
      timer.current = setTimeout(() => setEntered(true), reducedMotion() ? RM_FADE_MS + FALLBACK_SLACK_MS : ENTER_FALLBACK_MS);
    } else if (wasOpen.current) {
      setEntered(false);
      setExiting(true);
      timer.current = setTimeout(() => setExiting(false), (reducedMotion() ? RM_FADE_MS : exitMs) + FALLBACK_SLACK_MS);
    }
    wasOpen.current = open;
    return stop;
  }, [open]);

  const closing = !open && (exiting || wasOpen.current);
  const onAnimationEnd = useCallback(
    (e: Event): void => {
      if (e.target !== e.currentTarget) return;
      if (open) {
        stop();
        setEntered(true);
      } else if (exiting) {
        stop();
        setExiting(false);
      }
    },
    [open, exiting],
  );
  return { mounted: open || closing, phase: open ? (entered ? 'open' : 'enter') : 'exit', onAnimationEnd };
}

// ---- prefetch of lazy chunks ----

type Loader<M = unknown> = () => Promise<M>;

const pending = new Map<Loader, Promise<unknown>>();
const loaded = new Map<Loader, unknown>();

/** The module a loader already delivered, or undefined (ui/Lazy.tsx renders from it in the same frame). */
export function loadedModule<M>(load: Loader<M>): M | undefined {
  return loaded.get(load) as M | undefined;
}

/**
 * Starts (once) and awaits a chunk load; resolves with the module, or undefined when it failed (a failed load is forgotten so the next
 * call retries). The loader must be a stable module-level function: both this cache and Lazy key on its identity.
 */
export function prefetch<M>(load: Loader<M>): Promise<M | undefined> {
  if (loaded.has(load)) return Promise.resolve(loaded.get(load) as M);
  let p = pending.get(load) as Promise<M | undefined> | undefined;
  if (!p) {
    p = load().then(
      (m) => {
        loaded.set(load, m);
        pending.delete(load);
        return m;
      },
      () => {
        pending.delete(load);
        return undefined;
      },
    );
    pending.set(load, p);
  }
  return p;
}

/** Runs `fn` when the browser is idle (setTimeout fallback, Safari). Returns a cancel function. */
export function idle(fn: () => void, timeoutMs = 2000): () => void {
  const w = globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (typeof w.requestIdleCallback === 'function') {
    const id = w.requestIdleCallback(fn, { timeout: timeoutMs });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = setTimeout(fn, 200);
  return () => clearTimeout(id);
}

/** Warms the chunks when the browser is idle, one per idle slot (never a burst on the main thread). Returns a cancel function. */
export function prefetchIdle(...loaders: Loader[]): () => void {
  let cancel = (): void => undefined;
  let stopped = false;
  const next = (i: number): void => {
    if (stopped || i >= loaders.length) return;
    cancel = idle(() => {
      void prefetch(loaders[i]!).then(() => next(i + 1));
    });
  };
  next(0);
  return () => {
    stopped = true;
    cancel();
  };
}

/** Event props that warm the chunks the moment the user shows intent (pointer enters / presses, keyboard focus). Spread on the trigger. */
export function intentProps(...loaders: Loader[]): { onPointerEnter: () => void; onPointerDown: () => void; onFocus: () => void } {
  const go = (): void => {
    for (const l of loaders) void prefetch(l);
  };
  return { onPointerEnter: go, onPointerDown: go, onFocus: go };
}

/** Test hook: forget every cached module / pending load. */
export function resetPrefetchForTests(): void {
  pending.clear();
  loaded.clear();
}
