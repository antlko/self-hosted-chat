import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANIM_EVENT, setAnimatePref } from '../mesh';
import { mountFx } from './run';
import type { Clock } from './loop';

let now = 0;
let next = 1;
const pending = new Map<number, () => void>();
const clock: Clock = { raf: (cb) => (pending.set(next, () => cb(now)), next++), caf: (id) => void pending.delete(id), now: () => now };
const tick = (n: number): void => {
  for (let i = 0; i < n; i++) {
    now += 1000 / 60;
    const cbs = [...pending.values()];
    pending.clear();
    cbs.forEach((f) => f());
  }
};
let reduce = false;
const listeners = new Set<() => void>();
const setReduce = (v: boolean): void => {
  reduce = v;
  listeners.forEach((f) => f());
};
const setHidden = (v: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

function make(still = false) {
  const g = { addColorStop: () => undefined };
  const ctx = new Proxy({ createLinearGradient: () => g, createRadialGradient: () => g } as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : () => undefined),
    set: (t, k: string, v) => ((t[k] = v), true),
  });
  const overlay = document.createElement('canvas');
  overlay.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
  const host = document.createElement('div');
  const m = mountFx({ host, meshes: [], overlay, id: 'fx-stars', colors: ['#000000', '#111111', '#222222', '#333333'], dark: true, still, clock })!;
  return { m, overlay };
}

beforeEach(() => {
  now = 0;
  pending.clear();
  reduce = false;
  localStorage.clear();
  document.documentElement.removeAttribute('data-lowfx');
  setHidden(false);
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduced-motion') ? reduce : false,
    addEventListener: (_: string, f: () => void) => void listeners.add(f),
    removeEventListener: (_: string, f: () => void) => void listeners.delete(f),
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  listeners.clear();
});

describe('mountFx pausing rules', () => {
  it('runs, then stops at once under reduced motion, a hidden page, low-effects mode and the local switch, and resumes when they clear', () => {
    const { m, overlay } = make();
    expect(overlay.dataset.fx).toBe('run');
    tick(30);
    const n0 = m.loop.frames;
    expect(n0).toBeGreaterThan(5);
    expect(overlay.dataset.frames).toBe(String(n0));

    setReduce(true);
    expect(overlay.dataset.fx).toBe('still');
    expect(pending.size).toBe(0);
    tick(30);
    expect(m.loop.frames).toBe(n0);
    setReduce(false);
    expect(overlay.dataset.fx).toBe('run');

    setHidden(true);
    expect(overlay.dataset.fx).toBe('still');
    const n1 = m.loop.frames;
    tick(30);
    expect(m.loop.frames).toBe(n1);
    setHidden(false);

    document.documentElement.setAttribute('data-lowfx', '');
    localStorage.removeItem('wp-animate');
    window.dispatchEvent(new Event(ANIM_EVENT)); // auto: low-effects mode does not stop the animation (only reduce-motion does)
    expect(overlay.dataset.fx).toBe('run');
    document.documentElement.removeAttribute('data-lowfx');
    window.dispatchEvent(new Event(ANIM_EVENT));
    expect(overlay.dataset.fx).toBe('run');

    setAnimatePref(false);
    expect(overlay.dataset.fx).toBe('still');
    const n2 = m.loop.frames;
    tick(30);
    expect(m.loop.frames).toBe(n2);
    setAnimatePref(true);
    expect(overlay.dataset.fx).toBe('run');
    tick(30);
    expect(m.loop.frames).toBeGreaterThan(n2);
    m.stop();
    expect(pending.size).toBe(0);
  });
  it('an explicit "on" animates despite reduce-motion and low-effects mode; "off" and auto+reduced stay still', () => {
    reduce = true;
    document.documentElement.setAttribute('data-lowfx', '');
    const a = make();
    expect(a.overlay.dataset.fx).toBe('still'); // auto + reduced
    setAnimatePref(true);
    expect(a.overlay.dataset.fx).toBe('run');
    tick(20);
    expect(a.m.loop.frames).toBeGreaterThan(3);
    setAnimatePref(false);
    expect(a.overlay.dataset.fx).toBe('still');
    a.m.stop();
  });
  it('a reduced-motion device never starts the loop (still frame only); a thumbnail never runs', () => {
    reduce = true;
    const a = make();
    expect(a.overlay.dataset.fx).toBe('still');
    tick(20);
    expect(a.m.loop.frames).toBe(0);
    reduce = false;
    const b = make(true);
    tick(20);
    expect(b.m.loop.frames).toBe(0);
    expect(b.overlay.dataset.fx).toBe('still');
  });
  it('an unknown effect id mounts nothing', () => {
    const overlay = document.createElement('canvas');
    expect(mountFx({ host: document.createElement('div'), meshes: [], overlay, id: 'fx-nope', colors: [], dark: false })).toBeNull();
  });
});
