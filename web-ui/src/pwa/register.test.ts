import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** registerSW against a fake registration: when the page asks the browser for a new sw.js. */
function fakeSW() {
  const reg = { update: vi.fn(() => Promise.resolve()), addEventListener: vi.fn(), waiting: null, installing: null };
  const sw = {
    controller: {},
    register: vi.fn(() => Promise.resolve(reg)),
    getRegistration: vi.fn(() => Promise.resolve({ active: {} })),
    addEventListener: vi.fn(),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  return { reg, sw };
}
const vis = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('registerSW update checks', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    vi.stubEnv('PROD', true);
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('asks for a new worker right at registration, then on foreground / online (at most every minute) and every 30 min', async () => {
    const { reg } = fakeSW();
    const m = await import('./register');
    await m.registerSW();
    expect(reg.update).toHaveBeenCalledTimes(1); // boot: no delay
    vis('hidden');
    vis('visible');
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(1); // throttled
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    vis('visible');
    expect(reg.update).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(2); // throttled again
    await vi.advanceTimersByTimeAsync(m.CHECK_MIN_MS + 1);
    window.dispatchEvent(new Event('online'));
    expect(reg.update).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(m.CHECK_EVERY_MS);
    expect(reg.update.mock.calls.length).toBeGreaterThanOrEqual(4); // periodic while visible
  });

  it('a rejected check is ignored (tried again at the next trigger)', async () => {
    const { reg } = fakeSW();
    reg.update.mockRejectedValue(new Error('offline'));
    const m = await import('./register');
    await expect(m.registerSW()).resolves.toBe(reg);
  });
});
