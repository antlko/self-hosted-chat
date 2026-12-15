/**
 * Animated built-in backgrounds (ADR-016): eight small effects drawn with the 2D canvas API over the preset's mesh. Pure drawing: an effect is
 * `create(w, h, dark, seed)` -> `{ drift, draw(ctx, t, dt) }`, deterministic for a seed (a seeded generator, no Math.random), so a test can
 * count calls and the still frame is always the same. `drift` > 0 also moves the mesh itself (slots per second; the runner repaints the mesh canvas).
 * Everything is sized from min(w, h) so it looks the same on a phone and on a desktop; the work per frame is bounded by the constants below
 * (<= 90 primitives). Nothing here touches the DOM, timers or the network.
 */
export const FX_IDS = ['fx-aurora', 'fx-shimmer', 'fx-bokeh', 'fx-waves', 'fx-stars', 'fx-snow', 'fx-rain', 'fx-embers'] as const;
export type FxId = (typeof FX_IDS)[number];
export const isFxId = (id: string): id is FxId => (FX_IDS as readonly string[]).includes(id);

/** The part of CanvasRenderingContext2D the effects use (a test passes a recorder). */
export type Ctx = Pick<
  CanvasRenderingContext2D,
  'clearRect' | 'fillRect' | 'beginPath' | 'arc' | 'fill' | 'stroke' | 'moveTo' | 'lineTo' | 'closePath' | 'createLinearGradient' | 'createRadialGradient' | 'save' | 'restore'
> & { fillStyle: unknown; strokeStyle: unknown; globalAlpha: number; lineWidth: number; lineCap: CanvasLineCap };

export interface Effect {
  /** Mesh slots per second the colour points also drift (0 = the mesh stays still). */
  drift: number;
  /** Draws the frame at `t` seconds of running time (`dt` since the last frame; 0 for the still frame). Clears the canvas itself. */
  draw(ctx: Ctx, t: number, dt: number): void;
}

/** mulberry32: small, fast, seedable. */
export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAU = Math.PI * 2;
const wrap01 = (v: number): number => v - Math.floor(v);

/** Hard cap of drawn primitives per frame, any effect, any size (the per-frame cost does not grow with the screen). */
export const MAX_PRIMITIVES = 90;
const N = { bokeh: 14, stars: 70, snow: 70, rain: 60, embers: 34 } as const;

export function createEffect(id: FxId, w: number, h: number, dark: boolean, seed = 7): Effect {
  const r = rng(seed + FX_IDS.indexOf(id) * 101);
  const m = Math.max(1, Math.min(w, h));
  const W = Math.max(1, w);
  const H = Math.max(1, h);
  switch (id) {
    case 'fx-aurora':
      return { drift: 0.2, draw: (c) => c.clearRect(0, 0, W, H) };
    case 'fx-shimmer': {
      // a soft diagonal sheen sliding across a slowly drifting mesh
      return {
        drift: 0.07,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          const x = (wrap01(t / 14) * 2.4 - 0.7) * W;
          const g = c.createLinearGradient(x - W * 0.35, 0, x + W * 0.35, H * 0.5);
          const a = dark ? 0.1 : 0.22;
          g.addColorStop(0, `rgba(255,255,255,0)`);
          g.addColorStop(0.5, `rgba(255,255,255,${a})`);
          g.addColorStop(1, `rgba(255,255,255,0)`);
          c.fillStyle = g;
          c.fillRect(0, 0, W, H);
        },
      };
    }
    case 'fx-bokeh': {
      const dots = Array.from({ length: N.bokeh }, () => ({ x: r(), y: r(), rad: 0.05 + r() * 0.12, ph: r() * TAU, sp: 0.04 + r() * 0.06, a: 0.1 + r() * 0.13 }));
      return {
        drift: 0.03,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          for (const d of dots) {
            const x = (d.x + Math.sin(t * d.sp * TAU + d.ph) * 0.06) * W;
            const y = (d.y + Math.cos(t * d.sp * 0.8 * TAU + d.ph) * 0.05) * H;
            const rad = d.rad * m;
            const g = c.createRadialGradient(x, y, 0, x, y, rad);
            const a = d.a * (dark ? 0.8 : 1) * (0.75 + 0.25 * Math.sin(t * 0.5 + d.ph));
            g.addColorStop(0, `rgba(255,255,255,${a.toFixed(3)})`);
            g.addColorStop(0.7, `rgba(255,255,255,${(a * 0.45).toFixed(3)})`);
            g.addColorStop(1, 'rgba(255,255,255,0)');
            c.fillStyle = g;
            c.beginPath();
            c.arc(x, y, rad, 0, TAU);
            c.fill();
          }
        },
      };
    }
    case 'fx-waves': {
      const layers = [
        { y: 0.74, amp: 0.022, k: 1.6, sp: 0.22, a: 0.16 },
        { y: 0.82, amp: 0.028, k: 1.1, sp: -0.16, a: 0.2 },
        { y: 0.9, amp: 0.034, k: 0.8, sp: 0.1, a: 0.26 },
      ];
      return {
        drift: 0.04,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          for (const L of layers) {
            c.fillStyle = `rgba(255,255,255,${(L.a * (dark ? 0.55 : 1)).toFixed(3)})`;
            c.beginPath();
            c.moveTo(0, H);
            for (let i = 0; i <= 24; i++) {
              const u = i / 24;
              c.lineTo(u * W, (L.y + Math.sin(u * TAU * L.k + t * L.sp * TAU) * L.amp) * H);
            }
            c.lineTo(W, H);
            c.closePath();
            c.fill();
          }
        },
      };
    }
    case 'fx-stars': {
      const stars = Array.from({ length: N.stars }, () => ({ x: r(), y: r(), s: 0.4 + r() * 1.3, ph: r() * TAU, sp: 0.3 + r() * 1.1 }));
      return {
        drift: 0.012,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          c.fillStyle = '#fff';
          for (const s of stars) {
            c.globalAlpha = 0.25 + 0.7 * (0.5 + 0.5 * Math.sin(t * s.sp + s.ph));
            c.beginPath();
            c.arc(s.x * W, s.y * H, (s.s * m) / 380 + 0.4, 0, TAU);
            c.fill();
          }
          c.globalAlpha = 1;
        },
      };
    }
    case 'fx-snow': {
      const flakes = Array.from({ length: N.snow }, () => ({ x: r(), y: r(), s: 0.5 + r() * 1.6, v: 0.03 + r() * 0.05, sw: 0.01 + r() * 0.02, ph: r() * TAU }));
      return {
        drift: 0,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          c.fillStyle = '#fff';
          for (const f of flakes) {
            c.globalAlpha = 0.35 + f.s * 0.28;
            c.beginPath();
            c.arc((wrap01(f.x + Math.sin(t * 0.6 + f.ph) * f.sw)) * W, wrap01(f.y + t * f.v) * H, (f.s * m) / 300 + 0.6, 0, TAU);
            c.fill();
          }
          c.globalAlpha = 1;
        },
      };
    }
    case 'fx-rain': {
      const drops = Array.from({ length: N.rain }, () => ({ x: r(), y: r(), len: 0.025 + r() * 0.04, v: 0.55 + r() * 0.5, a: 0.15 + r() * 0.2 }));
      return {
        drift: 0,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          c.strokeStyle = '#fff';
          c.lineWidth = Math.max(1, m / 420);
          c.lineCap = 'round';
          for (const d of drops) {
            const y = wrap01(d.y + t * d.v) * H;
            const x = wrap01(d.x - t * d.v * 0.08) * W;
            c.globalAlpha = d.a;
            c.beginPath();
            c.moveTo(x, y);
            c.lineTo(x - d.len * H * 0.14, y + d.len * H);
            c.stroke();
          }
          c.globalAlpha = 1;
        },
      };
    }
    case 'fx-embers': {
      const sparks = Array.from({ length: N.embers }, () => ({ x: r(), y: r(), s: 0.6 + r() * 1.5, v: 0.025 + r() * 0.05, sw: 0.015 + r() * 0.03, ph: r() * TAU }));
      return {
        drift: 0.02,
        draw(c, t) {
          c.clearRect(0, 0, W, H);
          for (const s of sparks) {
            const life = wrap01(s.y - t * s.v); // 1 at the bottom, 0 at the top
            const x = (s.x + Math.sin(t * 0.9 + s.ph) * s.sw) * W;
            const rad = (s.s * m) / 160 + 0.8;
            c.globalAlpha = Math.min(1, life * 1.6) * (dark ? 0.9 : 0.8);
            c.fillStyle = life > 0.5 ? '#ffe9a8' : '#ffb870';
            c.beginPath();
            c.arc(x, (1 - life) * H, rad, 0, TAU);
            c.fill();
          }
          c.globalAlpha = 1;
        },
      };
    }
  }
}

/** Largest overlay canvas (pixels) the runner allocates: the picture is smooth by design, so it is drawn small and scaled up by CSS. */
export const MAX_OVERLAY_PIXELS = 300_000;
/** Overlay size for a box of css pixels: the same aspect, at most MAX_OVERLAY_PIXELS, at least 1x1. */
export function overlaySize(cssW: number, cssH: number): { w: number; h: number } {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  const k = Math.min(1, Math.sqrt(MAX_OVERLAY_PIXELS / (w * h)));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
