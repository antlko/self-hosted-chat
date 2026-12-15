import { describe, expect, it } from 'vitest';
import { FX_IDS, MAX_OVERLAY_PIXELS, MAX_PRIMITIVES, createEffect, overlaySize, type Ctx, type MkSprite } from './effects';

function rec() {
  let draws = 0;
  let gradients = 0;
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
    fill: () => undefined,
    createLinearGradient: () => (gradients++, g),
    createRadialGradient: () => (gradients++, g),
    fillRect: () => undefined,
    arc: () => undefined,
    stroke: () => undefined,
    drawImage: () => void draws++,
  } as unknown as Ctx;
  return { ctx, draws: () => draws, gradients: () => gradients };
}

describe('sprite effects', () => {
  const made: number[] = [];
  const mk: MkSprite = (size, paint) => {
    made.push(size);
    paint(rec().ctx, size);
    return {} as CanvasImageSource;
  };
  for (const id of ['fx-bokeh', 'fx-stars', 'fx-snow', 'fx-embers'] as const) {
    it(`${id}: sprites are made once at creation, a frame draws them with no new gradient and within the primitive cap`, () => {
      made.length = 0;
      const e = createEffect(id, 600, 900, false, 7, mk);
      expect(made.length).toBeGreaterThan(0);
      const n = made.length;
      const a = rec();
      e.draw(a.ctx, 3, 0.03);
      e.draw(a.ctx, 3.04, 0.03);
      expect(a.gradients()).toBe(0);
      expect(a.draws()).toBeGreaterThan(0);
      expect(a.draws() / 2).toBeLessThanOrEqual(MAX_PRIMITIVES);
      expect(made.length).toBe(n);
    });
  }
  it('without a canvas for sprites every effect still draws (flat discs) and never throws', () => {
    for (const id of FX_IDS) expect(() => createEffect(id, 300, 500, true, 7, () => null).draw(rec().ctx, 3, 0.03), id).not.toThrow();
  });
  it('is deterministic for a seed', () => {
    const a = rec();
    const b = rec();
    createEffect('fx-snow', 400, 700, false, 3, mk).draw(a.ctx, 5, 0.03);
    createEffect('fx-snow', 400, 700, false, 3, mk).draw(b.ctx, 5, 0.03);
    expect(a.draws()).toBe(b.draws());
  });
});

describe('overlaySize with dpr', () => {
  it('uses at most 1.5 pixels per css pixel and 1.2M pixels', () => {
    expect(overlaySize(360, 640, 1)).toEqual({ w: 360, h: 640 });
    expect(overlaySize(360, 640, 2)).toEqual({ w: 540, h: 960 });
    expect(overlaySize(360, 640, 3)).toEqual({ w: 540, h: 960 });
    const big = overlaySize(1920, 1080, 2);
    expect(big.w * big.h).toBeLessThanOrEqual(MAX_OVERLAY_PIXELS * 1.01);
    expect(Math.abs(big.w / big.h - 1920 / 1080)).toBeLessThan(0.02);
    expect(overlaySize(0, 0, 2)).toEqual({ w: 1, h: 1 });
  });
});
