/**
 * Mesh gradient of the built-in chat backgrounds (ADR-014 section 4): four colour points on a small buffer (64x64), every pixel is the
 * inverse-distance-weighted mix of the four colours; CSS scales the canvas up smoothly. The colour math is PURE (no canvas, no DOM): the same
 * input gives the same bytes, so it is testable without a browser. Motion: the four points sit on a fixed ring of 8 slots; a message moves
 * them one slot (a short rAF tween, `MeshPlayer`), nothing runs while idle.
 */
import { lsGet, lsSet } from '../../app/storage';
import { reducedMotion } from '../../ui/motion';

export const MESH = 64;
export const SLOTS = 8;
export type Rgb = readonly [number, number, number];

/** The 8 slots of the ring (x, y in 0..1). Point i of a mesh sits on slot `phase + 2 * i`. */
const RING: readonly (readonly [number, number])[] = [
  [0.78, 0.14],
  [0.58, 0.3],
  [0.3, 0.2],
  [0.2, 0.52],
  [0.24, 0.86],
  [0.46, 0.7],
  [0.72, 0.84],
  [0.84, 0.5],
];

export function hexRgb(hex: string): Rgb {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  const v = n ? parseInt(n, 16) : 0;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const wrap = (f: number): number => ((f % SLOTS) + SLOTS) % SLOTS;
/** Position on the ring for a real-valued slot (linear between neighbours). Integer slots are exact. */
export function slotPoint(f: number): [number, number] {
  const w = wrap(f);
  const a = Math.floor(w);
  const t = w - a;
  const p = RING[a]!;
  if (t === 0) return [p[0], p[1]];
  const q = RING[(a + 1) % SLOTS]!;
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}

/** RGBA bytes (size x size, opaque) of the mesh for four colours at `phase` (slots). Pure; `out` is reused when given. */
export function meshPixels(colors: readonly string[], phase: number, size = MESH, out?: Uint8ClampedArray<ArrayBuffer>): Uint8ClampedArray<ArrayBuffer> {
  const rgb = colors.slice(0, 4).map(hexRgb);
  while (rgb.length < 4) rgb.push([0, 0, 0]);
  const pts = rgb.map((_, i) => slotPoint(phase + 2 * i));
  const buf = out && out.length === size * size * 4 ? out : new Uint8ClampedArray(size * size * 4);
  let o = 0;
  for (let y = 0; y < size; y++) {
    const py = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / size;
      let r = 0;
      let g = 0;
      let b = 0;
      let sum = 0;
      for (let i = 0; i < 4; i++) {
        const dx = px - pts[i]![0];
        const dy = py - pts[i]![1];
        const w = 1 / (dx * dx + dy * dy + 0.012);
        const c = rgb[i]!;
        r += c[0] * w;
        g += c[1] * w;
        b += c[2] * w;
        sum += w;
      }
      buf[o++] = Math.round(r / sum);
      buf[o++] = Math.round(g / sum);
      buf[o++] = Math.round(b / sum);
      buf[o++] = 255;
    }
  }
  return buf;
}

// ---- tween ------------------------------------------------------------------------------------------------------------

export const easeInOut = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Phase between two slots at progress `t` (0..1). At t >= 1 it is EXACTLY `to`. */
export const tweenPhase = (from: number, to: number, t: number): number => (t >= 1 ? to : from + (to - from) * easeInOut(t));

/**
 * One animated mesh: `shift()` moves the points one slot over `durMs` (a new shift mid-way restarts from where the points are). `paint(phase)` is
 * called once per frame while moving and once at the end with the exact target slot; no frame is requested while idle.
 */
export class MeshPlayer {
  /** Where the points are now (slots, not wrapped). */
  phase = 0;
  /** Where they are heading (an integer). */
  target = 0;
  private from = 0;
  private start = 0;
  private dur = 0;
  private id: number | undefined;
  constructor(
    private readonly paint: (phase: number) => void,
    private readonly clock: { raf: (cb: (t: number) => void) => number; caf: (id: number) => void; now: () => number } = {
      raf: (cb) => requestAnimationFrame(cb),
      caf: (id) => cancelAnimationFrame(id),
      now: () => performance.now(),
    },
  ) {}
  get moving(): boolean {
    return this.id !== undefined;
  }
  shift(durMs: number): void {
    this.target += 1;
    this.from = this.phase;
    this.start = this.clock.now();
    this.dur = Math.max(1, durMs);
    if (this.id === undefined) this.id = this.clock.raf(this.frame);
  }
  stop(): void {
    if (this.id !== undefined) this.clock.caf(this.id);
    this.id = undefined;
  }
  private frame = (): void => {
    const t = (this.clock.now() - this.start) / this.dur;
    this.phase = tweenPhase(this.from, this.target, t);
    this.paint(this.phase);
    this.id = t >= 1 ? undefined : this.clock.raf(this.frame);
  };
}

// ---- canvas + cache ---------------------------------------------------------------------------------------------------

const cache = new Map<string, Uint8ClampedArray<ArrayBuffer>>();
const CACHE_MAX = 80;
/** Static (integer slot) mesh bytes, cached per colours + slot (so per preset, theme and slot): a picker tile or a chat opens without recomputing. */
export function cachedMesh(colors: readonly string[], slot: number): Uint8ClampedArray<ArrayBuffer> {
  const key = `${colors.join('')}|${wrap(slot)}`;
  let b = cache.get(key);
  if (b) {
    cache.delete(key);
  } else {
    b = meshPixels(colors, wrap(slot));
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  }
  cache.set(key, b);
  return b;
}

/** Writes bytes into a canvas (no-op where canvas is unavailable, e.g. jsdom). */
export function putPixels(canvas: HTMLCanvasElement, bytes: Uint8ClampedArray<ArrayBuffer>): void {
  let ctx: CanvasRenderingContext2D | null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx || typeof ImageData === 'undefined') return;
  ctx.putImageData(new ImageData(bytes, MESH, MESH), 0, 0);
}

// ---- the local "Animate background" switch ------------------------------------------------------------------------------

const ANIM_KEY = 'wp-animate';
/** The choice (this device only, never sent): absent = auto (animate unless the system asks for less motion or the device is weak), '1' = on, '0' = off. */
export type AnimPref = 'auto' | 'on' | 'off';
export const animatePref = (): AnimPref => {
  const v = lsGet(ANIM_KEY);
  return v === '1' ? 'on' : v === '0' ? 'off' : 'auto';
};
/** Fired on `window` when the switch changes, so a running animated background re-evaluates at once (fx/watch.ts). */
export const ANIM_EVENT = 'wp-animate-change';
/** An explicit choice: "on" also wins over the system's reduce-motion and low-effects mode. */
export const setAnimatePref = (on: boolean): void => {
  lsSet(ANIM_KEY, on ? '1' : '0');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ANIM_EVENT));
};
/** Effective for the colour-point shift: explicit on, or auto while the system does not ask for reduced motion. */
export const animateOn = (): boolean => {
  const p = animatePref();
  return p === 'on' || (p === 'auto' && !reducedMotion());
};

/** `--dur-xl` etc. in ms (falls back when the variable is missing, e.g. in tests). */
export function tokenMs(name: string, fallback: number): number {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? (v.endsWith('ms') ? n : v.endsWith('s') ? n * 1000 : fallback) : fallback;
  } catch {
    return fallback;
  }
}
