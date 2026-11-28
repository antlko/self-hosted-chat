import { describe, expect, it } from 'vitest';
import { clampPan, DOUBLE_TAP_SCALE, MAX_SCALE, pinchScale, swipeDecision } from './zoom';

describe('viewer maths', () => {
  it('pinch scales proportionally and clamps to 1..5', () => {
    expect(pinchScale(1, 100, 200)).toBe(2);
    expect(pinchScale(2, 100, 10)).toBe(1);
    expect(pinchScale(2, 100, 1000)).toBe(MAX_SCALE);
    expect(pinchScale(1.5, 0, 50)).toBe(1.5);
  });
  it('pan stays inside the zoomed image; at scale 1 there is no pan', () => {
    expect(clampPan(1, 40, 40, 400, 800)).toEqual({ s: 1, x: 0, y: 0 });
    expect(clampPan(2, 999, -999, 400, 800)).toEqual({ s: 2, x: 200, y: -400 });
    expect(clampPan(DOUBLE_TAP_SCALE, 10, 10, 400, 800)).toEqual({ s: 2.5, x: 10, y: 10 });
    expect(clampPan(99, 0, 0, 400, 800).s).toBe(MAX_SCALE);
  });
  it('swipe: far or fast drags change photo, small slow ones snap back; RTL flips', () => {
    expect(swipeDecision(-120, 400, 360)).toBe(1);
    expect(swipeDecision(120, 400, 360)).toBe(-1);
    expect(swipeDecision(-40, 400, 360)).toBe(0);
    expect(swipeDecision(-40, 40, 360)).toBe(1);
    expect(swipeDecision(-5, 5, 360)).toBe(0);
    expect(swipeDecision(-120, 400, 360, true)).toBe(-1);
  });
});
