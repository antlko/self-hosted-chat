import { afterEach, describe, expect, it, vi } from 'vitest';
import { initLowFx, isLowFx, lowFx } from './lowfx';

describe('isLowFx', () => {
  it('is off for a normal device', () => {
    expect(isLowFx({})).toBe(false);
    expect(isLowFx({ deviceMemory: 8, hardwareConcurrency: 8 })).toBe(false);
    expect(isLowFx({ deviceMemory: 4, hardwareConcurrency: 4 })).toBe(false);
  });
  it('is on for low memory, few cores or reduced transparency', () => {
    expect(isLowFx({ deviceMemory: 2 })).toBe(true);
    expect(isLowFx({ deviceMemory: 0.5 })).toBe(true);
    expect(isLowFx({ hardwareConcurrency: 2 })).toBe(true);
    expect(isLowFx({ hardwareConcurrency: 1 })).toBe(true);
    expect(isLowFx({ reducedTransparency: true })).toBe(true);
  });
  it('ignores a zero or missing reading', () => {
    expect(isLowFx({ deviceMemory: 0, hardwareConcurrency: 0 })).toBe(false);
  });
});

describe('initLowFx', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('data-lowfx');
  });
  it('sets and clears data-lowfx on <html> from the media query', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduced-transparency') }));
    expect(initLowFx()).toBe(true);
    expect(document.documentElement.hasAttribute('data-lowfx')).toBe(true);
    expect(lowFx()).toBe(true);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8);
    expect(initLowFx()).toBe(false);
    expect(lowFx()).toBe(false);
    vi.restoreAllMocks();
  });
});
