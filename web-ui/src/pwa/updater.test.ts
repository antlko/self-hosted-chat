import { describe, expect, it } from 'vitest';
import { CAP_MS, createUpdater, MAX_AUTO, FRESH_MS, HIDDEN_MS, IDLE_MS, LOOP_KEY, LOOP_MS, TICK_MS, type UpdaterDeps } from './updater';
import { isBusy, registerBusy } from './busy';

function rig(over: Partial<{ busy: boolean; hidden: boolean; fresh: boolean }> = {}) {
  const st = { t: 1_000_000, busy: over.busy ?? false, hidden: over.hidden ?? false, reloads: 0, pending: [] as boolean[] };
  const timers = new Map<number, { at: number; fn: () => void }>();
  let id = 0;
  const mem = new Map<string, string>();
  const deps: UpdaterDeps = {
    now: () => st.t,
    busy: () => st.busy,
    hidden: () => st.hidden,
    reload: () => void st.reloads++,
    setTimer: (fn, ms) => {
      timers.set(++id, { at: st.t + ms, fn });
      return id;
    },
    clearTimer: (h) => void timers.delete(h as number),
    store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
  };
  const u = createUpdater(deps, (v) => st.pending.push(v));
  if (!over.fresh) u.activity(); // the user has already touched the page (a fresh, untouched page reloads at once)
  /** Advances the clock, firing due timers in order. */
  const advance = (ms: number): void => {
    const end = st.t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      st.t = due[1].at;
      due[1].fn();
    }
    st.t = end;
  };
  return { st, u, advance, mem, timers };
}

describe('auto-update reload policy', () => {
  it('an untouched page reloads at once within FRESH_MS of the start, not later, not when busy, not after input', () => {
    const a = rig({ fresh: true });
    a.advance(FRESH_MS - 1000);
    a.u.pending();
    expect(a.st.reloads).toBe(1);
    const late = rig({ fresh: true });
    late.advance(FRESH_MS + 1);
    late.u.pending();
    expect(late.st.reloads).toBe(0);
    const busy = rig({ fresh: true, busy: true });
    busy.u.pending();
    expect(busy.st.reloads).toBe(0);
    const touched = rig({ fresh: true });
    touched.u.activity();
    touched.u.pending();
    expect(touched.st.reloads).toBe(0);
  });

  it('the loop guard stops a second fresh reload right after the first', () => {
    const r = rig({ fresh: true });
    r.mem.set(LOOP_KEY, String(r.st.t - 1000));
    r.u.pending();
    expect(r.st.reloads).toBe(0);
    expect(r.u.isPending()).toBe(true);
  });

  it('reloads when the app has been in the background for a moment, not before (drafts flush on visibilitychange)', () => {
    const r = rig({ hidden: true });
    r.u.pending();
    expect(r.st.reloads).toBe(0);
    r.advance(HIDDEN_MS - 1);
    expect(r.st.reloads).toBe(0);
    r.advance(2);
    expect(r.st.reloads).toBe(1);
  });

  it('coming back to the app before the pause ends cancels the reload', () => {
    const r = rig();
    r.u.pending();
    r.st.hidden = true;
    r.u.visibility();
    r.advance(HIDDEN_MS - 500);
    r.st.hidden = false;
    r.u.visibility();
    r.advance(HIDDEN_MS * 2);
    expect(r.st.reloads).toBe(0);
    expect(r.u.isPending()).toBe(true);
  });

  it('waits while the user is active, then reloads after the idle time', () => {
    const r = rig();
    r.u.pending();
    expect(r.st.pending).toEqual([true]);
    r.advance(IDLE_MS - TICK_MS);
    r.u.activity(); // touched the screen: the idle clock restarts
    r.advance(IDLE_MS - TICK_MS);
    expect(r.st.reloads).toBe(0);
    r.advance(2 * TICK_MS);
    expect(r.st.reloads).toBe(1);
  });

  it('never reloads while busy (call, recording, first-run), not even in the background, and goes ahead when it ends', () => {
    const r = rig({ busy: true, hidden: true });
    r.u.pending();
    r.advance(10 * IDLE_MS);
    expect(r.st.reloads).toBe(0);
    expect(r.u.isPending()).toBe(true);
    r.st.busy = false;
    r.advance(TICK_MS + 1); // the next tick
    expect(r.st.reloads).toBe(1);
  });

  it('a visibility change to hidden reloads an active session after the pause', () => {
    const r = rig();
    r.u.pending();
    r.advance(TICK_MS);
    expect(r.st.reloads).toBe(0);
    r.st.hidden = true;
    r.u.visibility();
    expect(r.st.reloads).toBe(0); // not synchronously: the page is still flushing its draft
    r.advance(HIDDEN_MS + 1);
    expect(r.st.reloads).toBe(1);
  });

  it('the Update button reloads immediately, even while busy', () => {
    const r = rig({ busy: true });
    r.u.pending();
    r.u.now();
    expect(r.st.reloads).toBe(1);
    expect(r.mem.has(LOOP_KEY)).toBe(false); // a manual reload is not counted by the loop guard
  });

  it('loop guard: an automatic reload right after another one is left to the button', () => {
    const r = rig({ hidden: true });
    r.mem.set(LOOP_KEY, String(r.st.t - 5_000));
    r.u.pending();
    r.advance(LOOP_MS / 2);
    expect(r.st.reloads).toBe(0);
    expect(r.u.isPending()).toBe(true); // the bar stays
    r.advance(LOOP_MS); // guard window passed: normal rules again
    expect(r.st.reloads).toBe(1);
  });

  it('an automatic reload leaves the guard stamp for the next page', () => {
    const r = rig({ hidden: true });
    const t0 = r.st.t;
    r.u.pending();
    r.advance(HIDDEN_MS + 1);
    expect(r.st.reloads).toBe(1);
    expect(r.mem.get(LOOP_KEY)).toBe(String(t0 + HIDDEN_MS));
  });

  it('stop() (erase in progress) cancels everything', () => {
    const r = rig({ hidden: true });
    r.u.stop();
    r.u.pending();
    r.advance(10 * IDLE_MS);
    expect(r.st.reloads).toBe(0);
    expect(r.timers.size).toBe(0);
  });

  it('works without a usable store (private mode)', () => {
    const r = rig({ hidden: true });
    const bad = createUpdater({ ...({} as UpdaterDeps), now: () => 1_000_000, busy: () => false, hidden: () => true, reload: () => void r.st.reloads++, setTimer: () => 1, clearTimer: () => undefined, store: { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } });
    bad.pending();
    bad.now(); // a throwing store never blocks the reload
    expect(r.st.reloads).toBe(1);
  });

  it('pending() twice reloads once and reports once', () => {
    const r = rig();
    r.u.pending();
    r.u.pending();
    expect(r.st.pending).toEqual([true]);
    r.advance(IDLE_MS + TICK_MS);
    r.advance(IDLE_MS);
    expect(r.st.reloads).toBe(1);
  });
});

describe('automatic reload cap', () => {
  it('after MAX_AUTO automatic reloads in CAP_MS (alternating builds behind one tunnel) only the button reloads; the cap lifts later', () => {
    const mem = new Map<string, string>();
    let t = 1_000_000;
    let reloads = 0;
    const make = () => {
      const u = createUpdater({
        now: () => t,
        busy: () => false,
        hidden: () => false,
        reload: () => void reloads++,
        setTimer: () => 0,
        clearTimer: () => undefined,
        store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
      });
      return u;
    };
    for (let i = 0; i < MAX_AUTO; i++) {
      const u = make(); // a fresh page of every reload
      u.pending(); // young and untouched: reloads at once
      t += LOOP_MS + 1_000; // past the 30 s loop guard each time
    }
    expect(reloads).toBe(MAX_AUTO);
    const blocked = make();
    blocked.pending();
    expect(reloads).toBe(MAX_AUTO); // capped
    blocked.now(); // the user's own tap still works
    expect(reloads).toBe(MAX_AUTO + 1);
    t += CAP_MS + 1;
    const later = make();
    later.pending();
    expect(reloads).toBe(MAX_AUTO + 2);
  });

  it('works without a store: the in-memory log still caps one page', () => {
    const { u, st } = rig({ fresh: true });
    u.pending();
    expect(st.reloads).toBe(1);
  });
});

describe('busy registry', () => {
  it('any probe can block; a throwing probe never does; unregister works', () => {
    expect(isBusy()).toBe(false);
    let on = false;
    const off = registerBusy(() => on);
    const bad = registerBusy(() => {
      throw new Error('boom');
    });
    expect(isBusy()).toBe(false);
    on = true;
    expect(isBusy()).toBe(true);
    off();
    bad();
    expect(isBusy()).toBe(false);
  });
});
