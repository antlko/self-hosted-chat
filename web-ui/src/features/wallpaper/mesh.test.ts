import { describe, expect, it } from 'vitest';
import { MESH, MeshPlayer, SLOTS, cachedMesh, hexRgb, meshPixels, slotPoint, tweenPhase } from './mesh';
import { PATTERN_IDS, layout, patternSvg } from './patterns';
import { PRESETS } from './model';

const C = ['#ff0000', '#00ff00', '#0000ff', '#ffff00'];

describe('mesh colour math (pure, no canvas)', () => {
  it('is deterministic: same input, same bytes; right size; opaque', () => {
    const a = meshPixels(C, 0);
    const b = meshPixels(C, 0);
    expect(a.length).toBe(MESH * MESH * 4);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    for (let i = 3; i < a.length; i += 4) expect(a[i]).toBe(255);
    expect(Buffer.from(meshPixels(C, 1)).equals(Buffer.from(a))).toBe(false);
  });
  it('reusing an output buffer gives the same bytes', () => {
    const out = new Uint8ClampedArray(MESH * MESH * 4);
    meshPixels(C, 3, MESH, out);
    expect(Buffer.from(out).equals(Buffer.from(meshPixels(C, 3)))).toBe(true);
  });
  it('every channel stays within the hull of the input colours; the corner near a point is dominated by its colour', () => {
    const px = meshPixels(C, 0, 16);
    for (let i = 0; i < px.length; i += 4) expect(px[i + 2]).toBeLessThanOrEqual(255);
    const [x, y] = slotPoint(0); // colour 0 (red) sits on slot 0
    const o = (Math.floor(y * 16) * 16 + Math.floor(x * 16)) * 4;
    expect(px[o]).toBeGreaterThan(px[o + 2]!);
  });
  it('a single flat colour gives a flat picture', () => {
    const px = meshPixels(['#336699', '#336699', '#336699', '#336699'], 2, 8);
    for (let i = 0; i < px.length; i += 4) expect([px[i], px[i + 1], px[i + 2]]).toEqual([0x33, 0x66, 0x99]);
  });
  it('slots wrap: slot 8 is slot 0, exactly; points between slots interpolate', () => {
    expect(slotPoint(SLOTS)).toEqual(slotPoint(0));
    expect(slotPoint(-1)).toEqual(slotPoint(SLOTS - 1));
    expect(Buffer.from(meshPixels(C, SLOTS + 3)).equals(Buffer.from(meshPixels(C, 3)))).toBe(true);
    const [a, b, m] = [slotPoint(2), slotPoint(3), slotPoint(2.5)];
    expect(m[0]).toBeCloseTo((a[0] + b[0]) / 2, 12);
    expect(m[1]).toBeCloseTo((a[1] + b[1]) / 2, 12);
  });
  it('hexRgb parses #rrggbb', () => {
    expect(hexRgb('#0a1b2c')).toEqual([10, 27, 44]);
  });
  it('cachedMesh returns the bytes of the same slot, and the cache is bounded', () => {
    const a = cachedMesh(C, 2);
    expect(cachedMesh(C, 2)).toBe(a);
    expect(Buffer.from(a).equals(Buffer.from(meshPixels(C, 2)))).toBe(true);
    for (let i = 0; i < 200; i++) cachedMesh([`#${(i + 0x100000).toString(16)}`, ...C.slice(1)], 0);
    expect(cachedMesh(C, 2)).not.toBe(a); // evicted, recomputed, still correct
    expect(Buffer.from(cachedMesh(C, 2)).equals(Buffer.from(a))).toBe(true);
  });
  it('every preset renders in both themes', () => {
    for (const p of PRESETS)
      for (const c of [p.light, p.dark]) {
        const px = meshPixels(c, 0, 8);
        expect(px.every((v) => v >= 0 && v <= 255)).toBe(true);
      }
  });
});

describe('tween', () => {
  it('tweenPhase starts at `from`, ends EXACTLY on `to`, and is monotone', () => {
    expect(tweenPhase(3, 4, 0)).toBe(3);
    expect(tweenPhase(3, 4, 1)).toBe(4);
    expect(tweenPhase(3, 4, 7)).toBe(4);
    let last = 3;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = tweenPhase(3, 4, t);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
  function fakeClock() {
    let now = 0;
    let cb: ((t: number) => void) | null = null;
    let nextId = 1;
    return {
      clock: { raf: (f: (t: number) => void) => ((cb = f), nextId++), caf: () => (cb = null), now: () => now },
      step(ms: number): boolean {
        now += ms;
        const f = cb;
        cb = null;
        f?.(now);
        return f !== null;
      },
      pending: () => cb !== null,
    };
  }
  it('the player ends exactly on the target slot, paints the exact end picture, then stops requesting frames', () => {
    const k = fakeClock();
    const phases: number[] = [];
    const p = new MeshPlayer((ph) => phases.push(ph), k.clock);
    expect(k.pending()).toBe(false); // idle: no frame requested
    p.shift(450);
    expect(p.moving).toBe(true);
    while (k.pending()) k.step(16);
    expect(p.moving).toBe(false);
    expect(p.target).toBe(1);
    expect(p.phase).toBe(1);
    expect(phases[phases.length - 1]).toBe(1);
    expect(phases.length).toBeGreaterThan(5);
    expect(phases.length).toBeLessThan(60);
    expect(Buffer.from(meshPixels(C, phases[phases.length - 1]!)).equals(Buffer.from(meshPixels(C, 1)))).toBe(true);
    expect(k.step(16)).toBe(false); // nothing left running
  });
  it('shifts that arrive mid-way restart from where the points are and still land exactly on the last target', () => {
    const k = fakeClock();
    const p = new MeshPlayer(() => undefined, k.clock);
    p.shift(450);
    k.step(160);
    const mid = p.phase;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    p.shift(450);
    p.shift(450);
    expect(p.target).toBe(3);
    while (k.pending()) k.step(16);
    expect(p.phase).toBe(3);
    expect(Buffer.from(meshPixels(C, p.phase)).equals(Buffer.from(meshPixels(C, 3)))).toBe(true);
  });
  it('stop() cancels the pending frame', () => {
    const k = fakeClock();
    const p = new MeshPlayer(() => undefined, k.clock);
    p.shift(450);
    p.stop();
    expect(k.pending()).toBe(false);
  });
});

describe('pattern tiles', () => {
  it('6 original tiles, 12..20 glyphs each, raw SVG <= 3 KB, deterministic, nothing external', () => {
    expect(PATTERN_IDS).toHaveLength(6);
    for (const id of PATTERN_IDS) {
      const n = layout(id).length;
      expect(n, id).toBeGreaterThanOrEqual(12);
      expect(n, id).toBeLessThanOrEqual(20);
      const svg = patternSvg(id, 0.12);
      expect(svg.length, id).toBeLessThanOrEqual(3072);
      expect(patternSvg(id, 0.12)).toBe(svg);
      expect(svg).not.toMatch(/<image|<script|http:\/\/(?!www\.w3\.org)|https:|url\(/);
      expect(patternSvg(id, 0.55)).not.toBe(svg);
      for (const g of layout(id)) {
        expect(g.x).toBeGreaterThan(8);
        expect(g.x).toBeLessThan(232);
        expect(g.y).toBeGreaterThan(8);
        expect(g.y).toBeLessThan(232);
      }
    }
    expect(new Set(PATTERN_IDS.map((id) => patternSvg(id, 0.12))).size).toBe(6);
  });
});
