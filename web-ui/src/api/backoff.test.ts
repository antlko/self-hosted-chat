// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BACKOFF_BASE_MS, BACKOFF_JITTER, BACKOFF_MAX_MS, Backoff } from './backoff';

describe('Backoff', () => {
  it('doubles from 0.5 s up to 30 s (no jitter at random=0.5)', () => {
    const b = new Backoff(() => 0.5);
    expect([...Array(9)].map(() => b.next())).toEqual([500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_MAX_MS).toBe(30000);
  });

  it('applies +-30% jitter around each step', () => {
    const lo = new Backoff(() => 0);
    const hi = new Backoff(() => 0.999999);
    for (let i = 0; i < 10; i++) {
      const nominal = Math.min(30000, 500 * 2 ** i);
      expect(lo.next()).toBe(Math.round(nominal * (1 - BACKOFF_JITTER)));
      expect(hi.next()).toBeGreaterThanOrEqual(Math.round(nominal * 1.29));
      // (upper end of the jitter window)
    }
  });

  it('stays within [0.7, 1.3] x nominal for random inputs and resets after success', () => {
    const b = new Backoff();
    for (let i = 0; i < 200; i++) {
      const attempt = b.attempts;
      const v = b.next();
      const nominal = Math.min(30000, 500 * 2 ** attempt);
      expect(v).toBeGreaterThanOrEqual(Math.floor(nominal * 0.7));
      expect(v).toBeLessThanOrEqual(Math.ceil(nominal * 1.3));
    }
    b.reset();
    expect(b.attempts).toBe(0);
    const first = b.next();
    expect(first).toBeLessThanOrEqual(650);
  });
});
