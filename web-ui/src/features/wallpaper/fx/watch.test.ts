import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANIM_EVENT, setAnimatePref } from '../mesh';
import { watchFx } from './watch';

let reduce = false;
const mqListeners = new Set<() => void>();
const setHidden = (v: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  reduce = false;
  localStorage.clear();
  document.documentElement.removeAttribute('data-lowfx');
  setHidden(false);
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q.includes('reduced-motion') ? reduce : false,
    addEventListener: (_: string, f: () => void) => void mqListeners.add(f),
    removeEventListener: (_: string, f: () => void) => void mqListeners.delete(f),
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  mqListeners.clear();
});

describe('watchFx', () => {
  it('reports at once and on every change; the 3 switch states x reduce-motion x low-effects', () => {
    const seen: boolean[] = [];
    const stop = watchFx(document.createElement('div'), (r) => seen.push(r));
    expect(seen).toEqual([true]); // auto, nothing stops it (no IntersectionObserver in jsdom: visible)

    reduce = true;
    mqListeners.forEach((f) => f());
    expect(seen.at(-1)).toBe(false); // auto + reduce-motion
    setAnimatePref(true);
    expect(seen.at(-1)).toBe(true); // explicit on wins over reduce-motion
    document.documentElement.setAttribute('data-lowfx', '');
    window.dispatchEvent(new Event(ANIM_EVENT));
    expect(seen.at(-1)).toBe(true);
    setAnimatePref(false);
    expect(seen.at(-1)).toBe(false);
    localStorage.removeItem('wp-animate');
    reduce = false;
    window.dispatchEvent(new Event(ANIM_EVENT));
    expect(seen.at(-1)).toBe(true); // auto + lowfx: low-effects mode only drops the glass blur, it does not still the animation
    document.documentElement.removeAttribute('data-lowfx');
    window.dispatchEvent(new Event(ANIM_EVENT));
    expect(seen.at(-1)).toBe(true);
    setHidden(true);
    expect(seen.at(-1)).toBe(false);
    setHidden(false);

    stop();
    const n = seen.length;
    window.dispatchEvent(new Event(ANIM_EVENT));
    expect(seen.length).toBe(n);
    expect(mqListeners.size).toBe(0);
  });
});
