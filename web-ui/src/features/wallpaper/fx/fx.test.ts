import { describe, expect, it } from 'vitest';
import { FX_IDS, MAX_OVERLAY_PIXELS, MAX_PRIMITIVES, createEffect, overlaySize, rng, type Ctx } from './effects';
import { FX_FPS, FxLoop, animateAllowed, fxRunning, type Clock, type FxConditions } from './loop';

const ok: FxConditions = { reduced: false, lowfx: false, hidden: false, visible: true, pref: 'on' };

describe('fxRunning: when an animated background may run', () => {
  it('runs only when nothing stops it', () => {
    expect(fxRunning(ok)).toBe(true);
    expect(fxRunning({ ...ok, hidden: true })).toBe(false);
    for (const k of ['reduced', 'lowfx'] as const) expect(fxRunning({ ...ok, pref: 'auto', [k]: true }), k).toBe(false);
    expect(fxRunning({ ...ok, visible: false })).toBe(false);
    expect(fxRunning({ ...ok, pref: 'off' })).toBe(false);
  });
  it('the switch has three states: auto respects reduce-motion and low-effects mode, on overrides both, off never animates', () => {
    for (const reduced of [false, true]) {
      for (const lowfx of [false, true]) {
        expect(animateAllowed('on', reduced, lowfx), `on ${reduced} ${lowfx}`).toBe(true);
        expect(animateAllowed('off', reduced, lowfx), `off ${reduced} ${lowfx}`).toBe(false);
        expect(animateAllowed('auto', reduced, lowfx), `auto ${reduced} ${lowfx}`).toBe(!reduced && !lowfx);
      }
    }
    // explicit on still needs a shown page and a visible canvas
    expect(fxRunning({ reduced: true, lowfx: true, hidden: true, visible: true, pref: 'on' })).toBe(false);
    expect(fxRunning({ reduced: true, lowfx: true, hidden: false, visible: true, pref: 'on' })).toBe(true);
  });
});

function fakeClock() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, () => void>();
  const clock: Clock = { raf: (cb) => (pending.set(next, () => cb(now)), next++), caf: (id) => void pending.delete(id), now: () => now };
  /** Advance by one 60 Hz display frame, running the callbacks scheduled before it. */
  const frame = (ms = 1000 / 60): void => {
    now += ms;
    const cbs = [...pending.values()];
    pending.clear();
    cbs.forEach((f) => f());
  };
  return { clock, frame, pending };
}

describe('FxLoop', () => {
  it('caps the frame rate: 60 display frames in a second draw about 30', () => {
    const c = fakeClock();
    const l = new FxLoop(() => undefined, c.clock);
    l.setRunning(true);
    for (let i = 0; i < 60; i++) c.frame();
    expect(l.frames).toBeGreaterThanOrEqual(FX_FPS - 5);
    expect(l.frames).toBeLessThanOrEqual(FX_FPS + 1);
  });
  it('stopping cancels the pending frame at once and draws nothing more; resuming continues, dt is clamped', () => {
    const c = fakeClock();
    const seen: number[] = [];
    const l = new FxLoop((_t, dt) => void seen.push(dt), c.clock);
    l.setRunning(true);
    for (let i = 0; i < 10; i++) c.frame();
    const n = l.frames;
    l.setRunning(false);
    expect(c.pending.size).toBe(0);
    for (let i = 0; i < 30; i++) c.frame();
    expect(l.frames).toBe(n);
    c.frame(60_000); // a long stall while stopped
    l.setRunning(true);
    for (let i = 0; i < 6; i++) c.frame();
    expect(l.frames).toBeGreaterThan(n);
    expect(Math.max(...seen)).toBeLessThanOrEqual(0.1);
  });
  it('setRunning is idempotent (never two chains)', () => {
    const c = fakeClock();
    const l = new FxLoop(() => undefined, c.clock);
    l.setRunning(true);
    l.setRunning(true);
    expect(c.pending.size).toBe(1);
  });
});

function recCtx() {
  let prims = 0;
  const count = () => void prims++;
  const g = { addColorStop: () => undefined } as unknown as CanvasGradient;
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    clearRect: () => undefined,
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    closePath: () => undefined,
    createLinearGradient: () => g,
    createRadialGradient: () => g,
    fillRect: count,
    arc: count,
    fill: () => undefined,
    stroke: count,
    drawImage: count,
  } as unknown as Ctx;
  return { ctx, prims: () => prims };
}

describe('effects', () => {
  it('eight ids; every effect draws a bounded number of primitives per frame at any size, same input = same drawing', () => {
    expect(FX_IDS.length).toBe(8);
    for (const id of FX_IDS)
      for (const [w, h] of [
        [200, 300],
        [1920, 1080],
      ] as const) {
        const a = recCtx();
        const b = recCtx();
        createEffect(id, w, h, false).draw(a.ctx, 3.3, 0.04);
        createEffect(id, w, h, false).draw(b.ctx, 3.3, 0.04);
        expect(a.prims(), id).toBeLessThanOrEqual(MAX_PRIMITIVES);
        expect(a.prims()).toBe(b.prims());
      }
  });
  it('rng is deterministic; overlaySize caps the pixels and keeps the aspect', () => {
    const a = rng(5);
    const b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    const s = overlaySize(1920, 1080);
    expect(s.w * s.h).toBeLessThanOrEqual(MAX_OVERLAY_PIXELS * 1.01);
    expect(Math.abs(s.w / s.h - 1920 / 1080)).toBeLessThan(0.02);
    expect(overlaySize(100, 100)).toEqual({ w: 100, h: 100 });
    expect(overlaySize(0, 0)).toEqual({ w: 1, h: 1 });
  });
});
