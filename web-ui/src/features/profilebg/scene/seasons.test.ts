// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LEGACY_SEASON_BG_IDS, SEASON_BG_IDS } from '../../../engine/profilebg';
import { MAX_PRIMS, STILL_T, createScene, flashAt, hash01, seedOf, type Lay, type MkSprite } from './seasons';
import { sceneSize, MAX_PIXELS } from './mount';

/** A recording context: every call (and every property write) is logged, nothing is drawn. */
function recorder() {
  const log: string[] = [];
  const g = { addColorStop: () => undefined };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => {
      if (k in t) return t[k];
      if (k === 'createRadialGradient' || k === 'createLinearGradient') return () => g;
      return (...a: unknown[]) => {
        log.push(`${k}(${a.map((x) => (typeof x === 'number' ? x.toFixed(2) : typeof x === 'object' ? 'obj' : String(x))).join(',')})`);
      };
    },
    set: (t, k: string, v) => {
      t[k] = v;
      if (k === 'globalAlpha') log.push(`alpha=${(v as number).toFixed(3)}`);
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, log };
}
const sprites: { w: number; h: number }[] = [];
const mk: MkSprite = (w, h, paint) => {
  sprites.push({ w, h });
  paint(recorder().ctx); // the sprite painters run too (no throw, no NaN sizes)
  return { w, h } as unknown as CanvasImageSource;
};
const drawAt = (id: string, t: number, w = 720, h = 480, seed = 7, dark = false, lay?: Lay) => {
  const sc = createScene(id, w, h, dark, seed, mk, lay)!;
  const r = recorder();
  const prims = sc.draw(r.ctx, t, 0.033);
  return { prims, log: r.log.join('|') };
};

describe('seasons', () => {
  it.each(SEASON_BG_IDS)('%s draws a still frame within the primitive cap, light and dark, small and large', (id) => {
    for (const [w, h] of [[720, 480], [360, 150], [1200, 480]] as const)
      for (const dark of [false, true]) {
        const f = drawAt(id, STILL_T, w, h, 3, dark);
        expect(f.prims).toBeGreaterThan(5);
        expect(f.prims).toBeLessThanOrEqual(MAX_PRIMS);
        expect(f.log).not.toMatch(/NaN|Infinity/);
      }
  });
  it.each(SEASON_BG_IDS)('%s is deterministic per seed and differs between seeds', (id) => {
    expect(drawAt(id, 5.5, 720, 480, 11).log).toBe(drawAt(id, 5.5, 720, 480, 11).log);
    expect(drawAt(id, 5.5, 720, 480, 11).log).not.toBe(drawAt(id, 5.5, 720, 480, 12).log);
  });
  it.each(SEASON_BG_IDS)('%s moves: two moments differ; any moment stays in the cap and finite', (id) => {
    expect(drawAt(id, 4, 720, 480, 1).log).not.toBe(drawAt(id, 6, 720, 480, 1).log);
    for (let t = 0; t < 120; t += 1.7) {
      const f = drawAt(id, t, 720, 480, 1);
      expect(f.prims).toBeLessThanOrEqual(MAX_PRIMS);
      expect(f.log).not.toMatch(/NaN|Infinity/);
    }
  });
  it.each(SEASON_BG_IDS)('%s follows the header layouts (a list header with the ground strip and its fade, a hard-edged card, a tiny strip): cap, finite, deterministic', (id) => {
    const layouts: [number, number, Lay][] = [
      [750, 430, { g: 120, soft: 28 }], // the chat list at 375 x 215 css px, dpr 2
      [640, 300, { g: 104, soft: 0 }], // an info card
      [900, 330, { g: 104, soft: 32 }], // a wide drawer
      [120, 90, { g: 27, soft: 0 }], // a picker tile
      [300, 40, { g: 30, soft: 0 }], // a degenerate, very flat box: nothing may throw or turn NaN
    ];
    for (const [w, h, lay] of layouts)
      for (const dark of [false, true]) {
        for (const t of [STILL_T, 17.3, 61.9]) {
          const f = drawAt(id, t, w, h, 5, dark, lay);
          expect(f.prims).toBeLessThanOrEqual(MAX_PRIMS);
          expect(f.log).not.toMatch(/NaN|Infinity/);
        }
        expect(drawAt(id, 5.5, w, h, 9, dark, lay).log).toBe(drawAt(id, 5.5, w, h, 9, dark, lay).log);
      }
  });
  it('the layout reaches the scene: another strip height draws another picture of the same id', () => {
    for (const id of SEASON_BG_IDS)
      for (const dark of [false, true]) expect(drawAt(id, 4, 750, 430, 5, dark, { g: 120, soft: 28 }).log).not.toBe(drawAt(id, 4, 750, 430, 5, dark, { g: 200, soft: 28 }).log);
  });
  it('an unknown id has no scene', () => {
    expect(createScene('pf-monsoon', 100, 100, false, 1, mk)).toBeNull();
    expect(createScene('pf-winter-4', 100, 100, false, 1, mk)).toBeNull();
    expect(createScene('fx-snow', 100, 100, false, 1, mk)).toBeNull();
  });
  it('seedOf is stable and differs per id', () => {
    expect(seedOf('pf-winter')).toBe(seedOf('pf-winter'));
    expect(new Set(SEASON_BG_IDS.map(seedOf)).size).toBe(12);
  });
  it('a bare v1.12.0 id draws exactly variation 1; the 12 canonical ids draw 12 different pictures in each kind', () => {
    for (const id of LEGACY_SEASON_BG_IDS) for (const dark of [false, true]) expect(drawAt(id, 4, 720, 480, 5, dark).log).toBe(drawAt(`${id}-1`, 4, 720, 480, 5, dark).log);
    for (const dark of [false, true]) expect(new Set(SEASON_BG_IDS.map((id) => drawAt(id, 4, 720, 480, 5, dark).log)).size).toBe(12);
  });
  it('the light and the dark kind are different pictures of the same id', () => {
    for (const id of SEASON_BG_IDS) expect(drawAt(id, 4, 720, 480, 5, false).log, id).not.toBe(drawAt(id, 4, 720, 480, 5, true).log);
  });
});

describe('summer heat lightning is photosensitivity-safe', () => {
  it('never above alpha 0.35, flashes 7-12 s apart and 120 ms long; the still frame is dark', () => {
    const seed = 42;
    const dt = 0.01;
    const starts: number[] = [];
    let prev = 0;
    let max = 0;
    let lit = 0;
    for (let t = 0; t < 600; t += dt) {
      const a = flashAt(t, seed);
      max = Math.max(max, a);
      if (a > 0 && prev === 0) starts.push(t);
      if (a > 0) lit += dt;
      prev = a;
    }
    expect(max).toBeLessThanOrEqual(0.35 + 1e-9);
    expect(max).toBeGreaterThan(0.3);
    expect(starts.length).toBeGreaterThan(40);
    for (let i = 1; i < starts.length; i++) {
      const gap = starts[i] - starts[i - 1];
      expect(gap).toBeGreaterThanOrEqual(7 - 0.05);
      expect(gap).toBeLessThanOrEqual(12 + 0.05);
    }
    expect(lit / starts.length).toBeLessThan(0.14);
    expect(flashAt(STILL_T, seed)).toBe(0);
    expect(flashAt(STILL_T, 1)).toBe(0);
  });
  it('hash01 is in [0,1)', () => {
    for (let i = 0; i < 1000; i++) {
      const v = hash01(i);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('sceneSize', () => {
  it('caps dpr at 2 and the area at 600k pixels, keeping the aspect', () => {
    expect(sceneSize(300, 200, 1)).toEqual({ w: 300, h: 200 });
    expect(sceneSize(300, 200, 3)).toEqual({ w: 600, h: 400 });
    const big = sceneSize(1000, 700, 2);
    expect(big.w * big.h).toBeLessThanOrEqual(MAX_PIXELS + 2000);
    expect(Math.abs(big.w / big.h - 1000 / 700)).toBeLessThan(0.01);
  });
});
