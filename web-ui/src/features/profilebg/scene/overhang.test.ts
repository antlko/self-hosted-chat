// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { drawFallers, fallOver, fallers, mulberry32 } from './kit';

/** y (top edge) of every sprite drawn. */
function ys(over: number, t: number): number[] {
  const out: number[] = [];
  const ctx = { globalAlpha: 1, drawImage: (_s: unknown, _x: number, y: number) => void out.push(y), setTransform: () => undefined } as unknown as CanvasRenderingContext2D;
  const list = fallers(mulberry32(5), 60, [{} as never], 1, { v: [0.1, 0.2], sc: [1, 1], amp: [0, 0] });
  fallOver.px = over;
  try {
    drawFallers(ctx, list, t, 300, 150, 1, { d: 8, span: 1.1, margin: 0.05 });
  } finally {
    fallOver.px = 0;
  }
  return out;
}

describe('falling things continue below the scene box (the overhang)', () => {
  it('without an overhang nothing is drawn far below the box; with one they reach into it, the speed in px/s is the same', () => {
    const none = ys(0, 3);
    const some = ys(80, 3);
    expect(Math.max(...none)).toBeLessThan(150 * 1.1);
    expect(Math.max(...some)).toBeGreaterThan(150 + 20);
    expect(Math.max(...some)).toBeLessThan((150 + 80) * 1.1);
    // the same flake moves the same number of px in one second with or without the overhang (away from the wrap)
    const a0 = ys(0, 1)[0]!;
    const a1 = ys(0, 2)[0]!;
    const b0 = ys(80, 1)[0]!;
    const b1 = ys(80, 2)[0]!;
    expect(b1 - b0).toBeCloseTo(a1 - a0, 3);
  });
  it('a small spill (the real header: 12 px) keeps every flake within that distance below the box', () => {
    for (const t of [0.5, 3, 11, 29]) expect(Math.max(...ys(12, t))).toBeLessThan((150 + 12) * 1.1);
    expect(Math.max(...ys(12, 3))).toBeGreaterThan(150 - 1);
  });
  it('the shared offset is reset after use', () => {
    ys(50, 1);
    expect(fallOver.px).toBe(0);
  });
});
