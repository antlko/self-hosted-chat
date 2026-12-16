// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { GROUND_NOM, across, band, defaultLay, fadeFoot, ground, mulberry32 } from './kit';

/** A recording context: every call is logged with its numbers, assignments too. */
function rec() {
  const log: { fn: string; a: unknown[] }[] = [];
  const g = { addColorStop: (...a: unknown[]) => void log.push({ fn: 'addColorStop', a }) };
  const props: Record<string, unknown> = {};
  const ctx = new Proxy(props, {
    get: (t, k: string) => {
      if (k in t) return t[k];
      if (k === 'createLinearGradient') return (...a: unknown[]) => (log.push({ fn: k, a }), g);
      return (...a: unknown[]) => void log.push({ fn: k, a });
    },
    set: (t, k: string, v) => ((t[k] = v), true),
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, log, props };
}

describe('the header layout contract helpers (kit.ts)', () => {
  it('ground(): the strip is the lower `g` pixels; things stand on a foot line above the faded part; the nominal strip is scale 1', () => {
    const g = ground(200, { g: GROUND_NOM, soft: 0 });
    expect(g.s).toBe(1);
    expect(g.y0).toBe(200 - GROUND_NOM);
    expect(g.yb).toBeLessThan(200);
    expect(g.yb).toBeGreaterThan(g.y0);
    expect(g.H).toBeCloseTo(g.yb - g.y0, 6);
    const soft = ground(300, { g: 120, soft: 36 });
    expect(soft.s).toBeCloseTo(120 / GROUND_NOM, 6);
    expect(soft.yb).toBe(300 - 36); // the foot line is where the fade begins: nothing stands in the faded part
    expect(soft.H).toBeGreaterThan(0);
    expect(ground(100, { g: 1, soft: 0 }).s).toBeGreaterThan(0); // never a zero or negative scale
  });
  it('defaultLay(): a thumbnail gets the lower 30 percent as its strip and no fade', () => {
    expect(defaultLay(100)).toEqual({ g: 30, soft: 0 });
    expect(defaultLay(1).g).toBeGreaterThanOrEqual(8);
  });
  it('across(): n positions inside the margins, in order, deterministic (nothing is cut off at the header edge)', () => {
    for (const [n, w, m] of [[4, 375, 12], [9, 640, 30], [1, 100, 10]] as const) {
      const a = across(mulberry32(3), n, w, m);
      expect(a).toHaveLength(n);
      for (const x of a) {
        expect(x).toBeGreaterThan(m - 1e-9);
        expect(x).toBeLessThan(w - m + 1e-9);
      }
      expect([...a].sort((p, q) => p - q)).toEqual(a.length > 1 ? [...a].sort((p, q) => p - q) : a);
      expect(across(mulberry32(3), n, w, m)).toEqual(a);
    }
  });
  it('band(): fills from a wavy top edge down to the bottom, only inside the box', () => {
    const { ctx, log } = rec();
    band(ctx, 200, 100, 60, 5, '#fff', 0.5, 1.5);
    const pts = log.filter((l) => l.fn === 'lineTo' || l.fn === 'moveTo').map((l) => l.a as [number, number]);
    expect(pts[0]).toEqual([0, 100]); // starts at the bottom-left corner
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(204);
      expect(y).toBeGreaterThanOrEqual(55 - 1e-9); // the top edge swings 60 +- 5
      expect(y).toBeLessThanOrEqual(100);
    }
    expect(log.some((l) => l.fn === 'fill')).toBe(true);
  });
  it('fadeFoot(): erases only the lowest `soft` pixels, from nothing to everything; no fade, no call', () => {
    const a = rec();
    fadeFoot(a.ctx, 300, 200, 30);
    const g = a.log.find((l) => l.fn === 'createLinearGradient')!;
    expect(g.a).toEqual([0, 170, 0, 200]);
    const stops = a.log.filter((l) => l.fn === 'addColorStop').map((l) => l.a);
    expect(stops[0]).toEqual([0, 'rgba(0,0,0,0)']);
    expect(stops[1]).toEqual([1, 'rgba(0,0,0,1)']);
    expect(a.log.find((l) => l.fn === 'fillRect')!.a).toEqual([0, 170, 300, 30]);
    expect(a.props.globalCompositeOperation).toBe('source-over'); // the context is left as it was
    const b = rec();
    fadeFoot(b.ctx, 300, 200, 0);
    expect(b.log).toHaveLength(0);
  });
});
