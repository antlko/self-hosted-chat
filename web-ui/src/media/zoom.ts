/** Pure maths for the photo viewer (zoom, pan clamp, swipe decision). */
export const MAX_SCALE = 5;
export const DOUBLE_TAP_SCALE = 2.5;

export const pinchScale = (s0: number, d0: number, d: number): number => (d0 > 0 ? Math.max(1, Math.min(MAX_SCALE, s0 * (d / d0))) : s0);

/** The image box is fitted (contain) inside the stage (w x h); at scale s it may only be panned until its edge meets the stage edge. */
export function clampPan(s: number, x: number, y: number, w: number, h: number): { s: number; x: number; y: number } {
  const sc = Math.max(1, Math.min(MAX_SCALE, s));
  if (sc <= 1) return { s: 1, x: 0, y: 0 };
  const mx = (w * (sc - 1)) / 2;
  const my = (h * (sc - 1)) / 2;
  return { s: sc, x: Math.max(-mx, Math.min(mx, x)), y: Math.max(-my, Math.min(my, y)) };
}

/** -1 (previous), 0 (stay), +1 (next) from a horizontal drag of dx px that took ms; RTL flips the direction. */
export function swipeDecision(dx: number, ms: number, width: number, rtl = false): -1 | 0 | 1 {
  const v = Math.abs(dx) / Math.max(1, ms);
  const far = Math.abs(dx) > width * 0.25;
  const fast = v > 0.5 && Math.abs(dx) > 30;
  if (!far && !fast) return 0;
  const next = dx < 0; // finger moved left: show the next photo (LTR)
  return (rtl ? !next : next) ? 1 : -1;
}
