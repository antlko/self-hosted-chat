/**
 * The four seasonal profile backgrounds (ADR-016): autumn, winter, spring, summer. PURE: no DOM, no timers; every position is a closed-form function of
 * the time `t` and a seeded constant, so the same (id, size, seed) always draws the same frame, any frame can be drawn on its own (the still frame at
 * t = STILL_T is just `draw(ctx, 3)`), and a pause/resume never jumps. The sky is CSS (profilebg.css, paints before this chunk loads); this draws only
 * what stands in front of it. Everything static (hills, trees, branch, clouds) is painted ONCE into a sprite and blitted with one drawImage; moving
 * things are small pre-rendered sprites (leaves, petals, flakes, glows) so a frame is <= MAX_PRIMS cheap blits, no per-frame gradients or paths.
 * Sizes are in canvas pixels (the caller's w/h already include the device pixel ratio); `u` is the size unit that follows the canvas.
 */
/** Anything drawImage accepts (a canvas in the browser, a stub in tests). */
export type Sprite = CanvasImageSource;
/** Makes a w x h sprite and lets `paint` draw into it (the caller backs it with a canvas; tests with a stub). */
export type MkSprite = (w: number, h: number, paint: (c: CanvasRenderingContext2D) => void) => Sprite;
export interface Scene {
  /** Draws the frame at time `t` (seconds). Returns the number of primitives (drawImage calls) used. The caller clears the canvas first. */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number): number;
}
/** Per-frame ceiling of primitives (plan: <= 90). */
export const MAX_PRIMS = 90;
/** The moment of the still frame (thumbnails, reduced motion). */
export const STILL_T = 3;

const TAU = Math.PI * 2;
const sin = Math.sin;
const cos = Math.cos;

export function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A stable 0..1 value of an integer (no state: any cell can be asked in any order). */
export function hash01(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
/** A stable seed of an id string. */
export function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

const fmod = (a: number, b: number): number => ((a % b) + b) % b;
const unit = (w: number, h: number): number => Math.max(0.5, Math.sqrt(w * h) / 260);

/** A soft round glow (bright core, long falloff): bulbs, flakes, fireflies, the sun. */
function glow(mk: MkSprite, r: number, rgb: string, core = 1): Sprite {
  const s = Math.max(4, Math.ceil(r * 2));
  return mk(s, s, (c) => {
    const g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, `rgba(${rgb},${core})`);
    g.addColorStop(0.3, `rgba(${rgb},${core * 0.5})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
  });
}
/** A rolling hill band from `y` (fraction of h) down to the bottom. `flip` mirrors the swell. */
function hill(c: CanvasRenderingContext2D, w: number, h: number, y: number, amp: number, color: string, flip: boolean): void {
  const y0 = h * y;
  const a = amp * h * (flip ? -1 : 1);
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(0, h);
  c.lineTo(0, y0 + a * 0.4);
  c.bezierCurveTo(w * 0.3, y0 - a, w * 0.62, y0 + a, w, y0 - a * 0.5);
  c.lineTo(w, h);
  c.closePath();
  c.fill();
}
const disc = (c: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void => {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
};

/** Draws sprite `sp` centred at (x, y) with side `d` and opacity `a`. */
const blit = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, d: number, a: number): void => {
  ctx.globalAlpha = a;
  ctx.drawImage(sp, x - d / 2, y - d / 2, d, d);
};
/** Draws sprite `sp` (square, side `d`) rotated by `rot`, scaled (sx, 1), centred at (x, y). */
const blitRot = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, d: number, rot: number, sx: number, a: number): void => {
  const cs = cos(rot);
  const sn = sin(rot);
  ctx.globalAlpha = a;
  ctx.setTransform(cs * sx, sn * sx, -sn, cs, x, y);
  ctx.drawImage(sp, -d / 2, -d / 2, d, d);
};

/* ---------------------------------- autumn ---------------------------------- */

function autumn(w: number, h: number, dark: boolean, rnd: () => number, mk: MkSprite): Scene {
  const u = unit(w, h);
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.8, 0.06, '#c05a2c', false);
    hill(c, w, h, 0.9, 0.05, '#8c3524', true);
    // a cute round tree on the right
    const tx = w * 0.84;
    const by = h * 0.93;
    const th = h * 0.26;
    c.fillStyle = '#5b2d1d';
    c.beginPath();
    c.moveTo(tx - 4.5 * u, by);
    c.quadraticCurveTo(tx - 2 * u, by - th * 0.5, tx - 3 * u, by - th);
    c.lineTo(tx + 3 * u, by - th);
    c.quadraticCurveTo(tx + 2 * u, by - th * 0.5, tx + 4.5 * u, by);
    c.closePath();
    c.fill();
    const R = Math.min(h * 0.14, 34 * u);
    const cy = by - th - R * 0.55;
    const blobs: [number, number, number, string][] = [
      [-0.95, 0.25, 0.8, '#d4561f'],
      [0.95, 0.3, 0.78, '#d4561f'],
      [0, -0.1, 1, '#ec8a2e'],
      [-0.55, -0.45, 0.7, '#f5ad3b'],
      [0.5, -0.5, 0.66, '#f5ad3b'],
      [0, 0.45, 0.75, '#e0702b'],
    ];
    for (const [dx, dy, k, col] of blobs) disc(c, tx + dx * R, cy + dy * R, R * k, col);
    // a pumpkin on the near hill
    const px = w * 0.17;
    const py = h * 0.935;
    const rx = 10 * u;
    const ry = 8 * u;
    c.fillStyle = '#ff8c2a';
    c.beginPath();
    c.ellipse(px, py, rx, ry, 0, 0, TAU);
    c.fill();
    c.strokeStyle = 'rgba(150,60,10,.55)';
    c.lineWidth = Math.max(1, 1.1 * u);
    for (const k of [0.62, 0.28]) {
      c.beginPath();
      c.ellipse(px, py, rx * k, ry, 0, 0, TAU);
      c.stroke();
    }
    c.fillStyle = '#5a7a2a';
    c.fillRect(px - 1.3 * u, py - ry - 3.5 * u, 2.6 * u, 4.2 * u);
  });
  const sun = glow(mk, 70 * u, '255,236,170', 0.95);
  const d = Math.ceil(24 * u);
  const colors = ['#f4b73a', '#e2702b', '#b9402a'];
  const shape = (kind: number, col: string): Sprite =>
    mk(d, d, (c) => {
      const m = d / 2;
      c.translate(m, m);
      c.fillStyle = col;
      c.beginPath();
      if (kind === 0) {
        // classic oval leaf
        c.moveTo(0, -m * 0.92);
        c.bezierCurveTo(m * 0.9, -m * 0.5, m * 0.8, m * 0.5, 0, m * 0.85);
        c.bezierCurveTo(-m * 0.8, m * 0.5, -m * 0.9, -m * 0.5, 0, -m * 0.92);
      } else if (kind === 1) {
        // round, heart-like birch leaf
        c.moveTo(0, m * 0.9);
        c.bezierCurveTo(m * 1.05, m * 0.2, m * 0.8, -m * 0.9, 0, -m * 0.5);
        c.bezierCurveTo(-m * 0.8, -m * 0.9, -m * 1.05, m * 0.2, 0, m * 0.9);
      } else {
        // five-lobed maple
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * TAU - Math.PI / 2;
          const r = i % 2 === 0 ? m * 0.95 : m * 0.45;
          if (i === 0) c.moveTo(cos(a) * r, sin(a) * r);
          else c.lineTo(cos(a) * r, sin(a) * r);
        }
      }
      c.closePath();
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,.35)';
      c.lineWidth = Math.max(1, d / 18);
      c.beginPath();
      c.moveTo(0, -m * 0.55);
      c.lineTo(0, m * 0.85);
      c.stroke();
    });
  const sprites = [0, 1, 2].flatMap((k) => colors.map((col) => shape(k, col)));
  const leaves = Array.from({ length: 14 }, (_, i) => ({
    sp: sprites[i % sprites.length],
    x0: rnd(),
    y0: rnd(),
    v: 0.07 + 0.05 * rnd(),
    sc: 0.75 + 0.55 * rnd(),
    amp: (14 + 22 * rnd()) * u,
    f: 0.5 + 0.5 * rnd(),
    ph: rnd() * TAU,
    rs: (rnd() - 0.5) * 1.8,
    a: 0.8 + 0.2 * rnd(),
    side: rnd() < 0.5 ? -1 : 1,
  }));
  const span = 1.3;
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sun, w * 0.2, h * 0.16, 150 * u, (0.55 + 0.1 * sin(t * 0.5)) * (dark ? 0.7 : 1));
      ctx.drawImage(back, 0, 0);
      n += 2;
      // a gust every 16 s: a short warm push to the side with a little extra spin
      const g = (fmod(t, 16) - 11) / 1.6;
      const gust = Math.exp(-g * g);
      for (const l of leaves) {
        const y = (fmod(l.y0 * span + l.v * t, span) - 0.15) * h;
        const x = l.x0 * w + sin(t * l.f + l.ph) * l.amp + gust * 42 * u * l.sc;
        const rot = l.ph + t * l.rs + sin(t * l.f * 1.3) * 0.6 + gust * 1.3 * l.side;
        blitRot(ctx, l.sp, x, y, d * l.sc, rot, 1, l.a);
        n++;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      return n;
    },
  };
}

/* ---------------------------------- winter ---------------------------------- */

function winter(w: number, h: number, dark: boolean, rnd: () => number, mk: MkSprite): Scene {
  const u = unit(w, h);
  const bulbCols = ['255,206,92', '255,120,150', '120,220,255', '255,160,70', '170,255,170'];
  /** The wire sags between three posts. */
  const garland = (x: number): number => h * 0.035 + h * 0.07 * Math.abs(sin((x / w) * 3 * Math.PI));
  const fir = (c: CanvasRenderingContext2D, x: number, base: number, H: number, Wd: number, body: string, orn: boolean): void => {
    c.fillStyle = '#3a2418';
    c.fillRect(x - Wd * 0.06, base - H * 0.1, Wd * 0.12, H * 0.12);
    const tiers = 4;
    const th = H * 0.38;
    for (let k = 0; k < tiers; k++) {
      const top = base - H + (k * (H * 0.9 - th)) / (tiers - 1);
      const hw = Wd * (0.34 + 0.2 * k);
      c.fillStyle = body;
      c.beginPath();
      c.moveTo(x, top);
      c.lineTo(x + hw, top + th);
      c.quadraticCurveTo(x, top + th * 0.86, x - hw, top + th);
      c.closePath();
      c.fill();
      // snow on the upper part of the tier
      c.fillStyle = 'rgba(255,255,255,.88)';
      c.beginPath();
      c.moveTo(x, top);
      c.lineTo(x + hw * 0.5, top + th * 0.5);
      c.quadraticCurveTo(x + hw * 0.25, top + th * 0.38, x, top + th * 0.52);
      c.quadraticCurveTo(x - hw * 0.25, top + th * 0.38, x - hw * 0.5, top + th * 0.5);
      c.closePath();
      c.fill();
      if (orn) {
        for (let j = 0; j < 2; j++) {
          const yy = top + th * (0.62 + 0.18 * j);
          const half = (hw * (yy - top)) / th;
          disc(c, x + (rnd() * 2 - 1) * half * 0.62, yy, Math.max(1.2, 2.1 * u), `rgb(${bulbCols[Math.floor(rnd() * 5)]})`);
        }
      }
    }
  };
  const fx = w * 0.8;
  const base = h * 0.93;
  const FH = Math.min(h * 0.74, 150 * u);
  const back = mk(w, h, (c) => {
    // far tiny fir, hills, the main fir, a string of wire along the top
    hill(c, w, h, 0.8, 0.05, '#7f9fd0', false);
    fir(c, w * 0.62, h * 0.88, FH * 0.55, FH * 0.38, '#17405a', false);
    hill(c, w, h, 0.9, 0.04, '#e9f2ff', true);
    fir(c, fx, base, FH, FH * 0.62, '#0f3a44', true);
    c.strokeStyle = 'rgba(10,20,50,.7)';
    c.lineWidth = Math.max(1, 1.1 * u);
    c.beginPath();
    for (let x = 0; x <= w; x += w / 24) {
      if (x === 0) c.moveTo(x, garland(x));
      else c.lineTo(x, garland(x));
    }
    c.stroke();
  });
  const bulbs = Array.from({ length: 9 }, (_, i) => {
    const x = ((i + 0.5) / 9) * w;
    return { x, y: garland(x) + 3 * u, sp: glow(mk, 10 * u, bulbCols[i % bulbCols.length], 1), f: 1.1 + 0.35 * (i % 3), ph: i * 1.7 };
  });
  const starS = Math.ceil(26 * u);
  const star = mk(starS, starS, (c) => {
    const m = starS / 2;
    const g = c.createRadialGradient(m, m, 0, m, m, m);
    g.addColorStop(0, 'rgba(255,240,170,.95)');
    g.addColorStop(0.35, 'rgba(255,220,120,.35)');
    g.addColorStop(1, 'rgba(255,220,120,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, starS, starS);
    c.fillStyle = '#fff3b0';
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU - Math.PI / 2;
      const r = i % 2 === 0 ? m * 0.62 : m * 0.2;
      if (i === 0) c.moveTo(m + cos(a) * r, m + sin(a) * r);
      else c.lineTo(m + cos(a) * r, m + sin(a) * r);
    }
    c.closePath();
    c.fill();
  });
  const flake = glow(mk, 8 * u, '255,255,255', 1);
  const flakes = Array.from({ length: 40 }, (_, i) => {
    const near = i >= 24;
    return {
      near,
      x0: rnd(),
      y0: rnd(),
      v: near ? 0.1 + 0.05 * rnd() : 0.045 + 0.03 * rnd(),
      d: (near ? 5 + 3 * rnd() : 2.5 + 1.8 * rnd()) * u,
      amp: (near ? 12 + 12 * rnd() : 6 + 8 * rnd()) * u,
      f: 0.4 + 0.5 * rnd(),
      ph: rnd() * TAU,
      a: near ? 0.95 : 0.6,
    };
  });
  const span = 1.1;
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      const dim = dark ? 0.8 : 1;
      for (const b of bulbs) {
        blit(ctx, b.sp, b.x, b.y, 20 * u, (0.55 + 0.45 * sin(t * b.f + b.ph)) * dim);
        n++;
      }
      blit(ctx, star, fx, base - FH, 28 * u, 0.75 + 0.25 * sin(t * 1.7));
      n++;
      for (const f of flakes) {
        const y = (fmod(f.y0 * span + f.v * t, span) - 0.05) * h;
        blit(ctx, flake, f.x0 * w + sin(t * f.f + f.ph) * f.amp, y, f.d * 2, f.a * dim);
        n++;
      }
      ctx.globalAlpha = 1;
      return n;
    },
  };
}

/* ---------------------------------- spring ---------------------------------- */

function spring(w: number, h: number, dark: boolean, rnd: () => number, mk: MkSprite): Scene {
  const u = unit(w, h);
  const blossom = (c: CanvasRenderingContext2D, x: number, y: number, r: number, col: string): void => {
    c.fillStyle = col;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU;
      disc(c, x + cos(a) * r * 0.62, y + sin(a) * r * 0.62, r * 0.55, col);
    }
    disc(c, x, y, r * 0.3, '#ffe27a');
  };
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.82, 0.05, '#bfe8cf', false);
    hill(c, w, h, 0.9, 0.05, '#97d6b3', true);
    // a blossom branch from the top-right corner
    c.strokeStyle = '#7a4b3a';
    c.lineCap = 'round';
    const bw = Math.max(2, 4 * u);
    const path: [number, number][] = [
      [w * 1.02, h * 0.04],
      [w * 0.86, h * 0.1],
      [w * 0.72, h * 0.2],
    ];
    c.lineWidth = bw;
    c.beginPath();
    c.moveTo(path[0][0], path[0][1]);
    c.quadraticCurveTo(w * 0.92, h * 0.06, path[1][0], path[1][1]);
    c.quadraticCurveTo(w * 0.78, h * 0.15, path[2][0], path[2][1]);
    c.stroke();
    c.lineWidth = bw * 0.55;
    c.beginPath();
    c.moveTo(w * 0.88, h * 0.09);
    c.quadraticCurveTo(w * 0.86, h * 0.2, w * 0.9, h * 0.3);
    c.moveTo(w * 0.8, h * 0.14);
    c.quadraticCurveTo(w * 0.74, h * 0.1, w * 0.68, h * 0.08);
    c.stroke();
    const spots: [number, number, number][] = [
      [0.96, 0.06, 1], [0.9, 0.09, 1.2], [0.84, 0.11, 1], [0.78, 0.16, 1.15], [0.73, 0.2, 0.95], [0.89, 0.2, 0.9], [0.9, 0.29, 1.05],
      [0.68, 0.08, 0.9], [0.8, 0.07, 0.8], [0.86, 0.17, 0.75], [0.94, 0.14, 0.8],
    ];
    spots.forEach(([fx, fy, k], i) => blossom(c, w * fx, h * fy, 7 * u * k, i % 3 === 0 ? '#ff9fc0' : '#ffc2d8'));
  });
  const bloom = glow(mk, 80 * u, '255,244,200', 0.85);
  const pd = Math.ceil(20 * u);
  const petal = (col: string): Sprite =>
    mk(pd, pd, (c) => {
      const m = pd / 2;
      c.translate(m, m);
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(0, -m * 0.2);
      c.bezierCurveTo(m * 0.9, -m * 1.1, m * 1.1, m * 0.5, 0, m * 0.95);
      c.bezierCurveTo(-m * 1.1, m * 0.5, -m * 0.9, -m * 1.1, 0, -m * 0.2);
      c.closePath();
      c.fill();
      c.fillStyle = 'rgba(255,255,255,.4)';
      c.beginPath();
      c.ellipse(0, m * 0.1, m * 0.2, m * 0.45, 0, 0, TAU);
      c.fill();
    });
  const ps = [petal('#ffc4d9'), petal('#ff9fc0'), petal('#ffd9e6')];
  const petals = Array.from({ length: 16 }, (_, i) => ({
    sp: ps[i % 3],
    x0: rnd(),
    y0: rnd(),
    v: 0.06 + 0.045 * rnd(),
    sc: 0.7 + 0.5 * rnd(),
    amp: (16 + 22 * rnd()) * u,
    f: 0.45 + 0.4 * rnd(),
    ph: rnd() * TAU,
    rs: (rnd() - 0.5) * 1.6,
    flip: 1.2 + rnd(),
    a: 0.85 + 0.15 * rnd(),
  }));
  const ws = Math.ceil(12 * u);
  const wing = mk(ws, ws, (c) => {
    c.fillStyle = '#fff';
    c.beginPath();
    c.ellipse(ws * 0.5, ws * 0.38, ws * 0.48, ws * 0.3, -0.5, 0, TAU);
    c.fill();
    c.fillStyle = '#ffa6cf';
    c.beginPath();
    c.ellipse(ws * 0.45, ws * 0.72, ws * 0.3, ws * 0.2, 0.5, 0, TAU);
    c.fill();
  });
  const span = 1.25;
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, bloom, w * 0.14, h * 0.14, 190 * u, (0.6 + 0.12 * sin(t * 0.45)) * (dark ? 0.7 : 1));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      for (const p of petals) {
        const y = (fmod(p.y0 * span + p.v * t, span) - 0.12) * h;
        const x = p.x0 * w + sin(t * p.f + p.ph) * p.amp;
        blitRot(ctx, p.sp, x, y, pd * p.sc, p.ph + t * p.rs + sin(t * p.f) * 0.5, 0.35 + 0.65 * Math.abs(cos(t * p.flip + p.ph)), p.a);
        n++;
      }
      // a small butterfly on a lazy loop: two flapping wings
      const bx = w * (0.45 + 0.2 * sin(t * 0.21)) + sin(t * 0.9) * 8 * u;
      const by = h * (0.55 + 0.1 * sin(t * 0.33 + 1)) + sin(t * 1.3) * 5 * u;
      const fl = Math.abs(sin(t * 9));
      ctx.globalAlpha = 0.95;
      for (const side of [-1, 1]) {
        ctx.setTransform(side, 0, 0, 1, bx, by); // the second wing is the first one mirrored
        ctx.drawImage(wing, 0, -6 * u, 11 * u * (0.25 + 0.75 * fl), 11 * u);
        n++;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      return n;
    },
  };
}

/* ---------------------------------- summer ---------------------------------- */

const FLASH_CELL = 9.5;
/** Heat lightning: one soft pulse per 9.5 s cell, starting 0..2.5 s into it => 7..12 s apart, 120 ms long, alpha <= 0.35 (at most ~8 flashes/min, never > 3/s). */
export function flashAt(t: number, seed: number): number {
  const k = Math.floor(t / FLASH_CELL);
  const start = k * FLASH_CELL + 2.5 * hash01(k + seed);
  const u = (t - start) / 0.12;
  return u >= 0 && u < 1 ? 0.35 * sin(Math.PI * u) : 0;
}

function summer(w: number, h: number, dark: boolean, rnd: () => number, mk: MkSprite, seed: number): Scene {
  const u = unit(w, h);
  const sx = w * 0.66;
  const sy = h * 0.7;
  const cloudAt = (c: CanvasRenderingContext2D, fill: string): void => {
    const cx = w * 0.2;
    const cy = h * 0.2;
    for (const [dx, dy, r] of [[-30, 4, 14], [-12, -6, 19], [10, -2, 22], [32, 4, 15], [0, 8, 18]] as const) disc(c, cx + dx * u, cy + dy * u, r * u, fill);
  };
  const back = mk(w, h, (c) => {
    for (let i = 0; i < 12; i++) disc(c, rnd() * w, rnd() * h * 0.3, Math.max(0.8, (0.7 + rnd()) * u), `rgba(255,255,255,${0.35 + 0.35 * rnd()})`);
    cloudAt(c, 'rgba(80,45,120,.55)');
    disc(c, sx, sy, 20 * u, '#fff1b8');
    hill(c, w, h, 0.84, 0.05, '#4a2a66', false);
    hill(c, w, h, 0.92, 0.04, '#2b1745', true);
    // a palm silhouette on the left
    const px = w * 0.13;
    const py = h * 0.95;
    const ph = h * 0.5;
    c.strokeStyle = '#1b0f30';
    c.lineCap = 'round';
    c.lineWidth = Math.max(2, 4 * u);
    c.beginPath();
    c.moveTo(px, py);
    c.quadraticCurveTo(px + 9 * u, py - ph * 0.55, px + 4 * u, py - ph);
    c.stroke();
    c.fillStyle = '#1b0f30';
    for (const a of [-2.7, -2.2, -1.7, -1.1, -0.5, 0.1]) {
      c.save();
      c.translate(px + 4 * u, py - ph);
      c.rotate(a);
      c.beginPath();
      c.ellipse(15 * u, 0, 16 * u, 3.6 * u, 0, 0, TAU);
      c.fill();
      c.restore();
    }
  });
  const lit = mk(w, h, (c) => cloudAt(c, 'rgba(255,215,235,1)'));
  const flashGlow = glow(mk, 70 * u, '255,225,240', 1);
  const sunGlow = glow(mk, 120 * u, '255,190,110', 0.95);
  const fly = glow(mk, 9 * u, '255,252,150', 1);
  const flies = Array.from({ length: 14 }, () => ({
    x0: 0.08 + 0.84 * rnd(),
    y0: 0.5 + 0.38 * rnd(),
    ax: (10 + 22 * rnd()) * u,
    ay: (6 + 14 * rnd()) * u,
    f1: 0.25 + 0.3 * rnd(),
    f2: 0.3 + 0.3 * rnd(),
    p1: rnd() * TAU,
    p2: rnd() * TAU,
    fl: 0.5 + 0.7 * rnd(),
    p3: rnd() * TAU,
    d: (11 + 8 * rnd()) * u,
  }));
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sunGlow, sx, sy, 300 * u, (0.8 + 0.1 * sin(t * 0.6)) * (dark ? 0.75 : 1));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      const fa = flashAt(t, seed);
      if (fa > 0) {
        ctx.globalAlpha = fa;
        ctx.drawImage(lit, 0, 0);
        blit(ctx, flashGlow, w * 0.2, h * 0.2, 200 * u, fa);
        n += 2;
      }
      for (const f of flies) {
        const s = sin(t * f.fl + f.p3);
        blit(ctx, fly, f.x0 * w + sin(t * f.f1 + f.p1) * f.ax, f.y0 * h + sin(t * f.f2 + f.p2) * f.ay, f.d * 2, 0.25 + 0.75 * Math.max(0, s) ** 2);
        n++;
      }
      ctx.globalAlpha = 1;
      return n;
    },
  };
}

/** Builds the scene of `pf-<season>` for a canvas of w x h pixels. Unknown id => null. */
export function createScene(id: string, w: number, h: number, dark: boolean, seed: number, mk: MkSprite): Scene | null {
  const rnd = mulberry32(seed);
  switch (id) {
    case 'pf-autumn':
      return autumn(w, h, dark, rnd, mk);
    case 'pf-winter':
      return winter(w, h, dark, rnd, mk);
    case 'pf-spring':
      return spring(w, h, dark, rnd, mk);
    case 'pf-summer':
      return summer(w, h, dark, rnd, mk, seed);
    default:
      return null;
  }
}
