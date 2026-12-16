/**
 * Shared pieces of the seasonal profile scenes (ADR-016): types, seeded randomness and the small drawing kit every scene is made of. PURE: no DOM, no timers.
 * Sizes are canvas pixels (the caller's w/h already include the device pixel ratio); `u` is the size unit that follows the canvas.
 */
/** Anything drawImage accepts (a canvas in the browser, a stub in tests). */
export type Sprite = CanvasImageSource;
/** Makes a w x h sprite and lets `paint` draw into it (the caller backs it with a canvas; tests with a stub). */
export type MkSprite = (w: number, h: number, paint: (c: CanvasRenderingContext2D) => void) => Sprite;
export interface Scene {
  /** Draws the frame at time `t` (seconds). Returns the number of primitives (drawImage calls) used. The caller clears the canvas first. */
  draw(ctx: CanvasRenderingContext2D, t: number, dt: number): number;
}
/**
 * The layout contract of a header (docs/UX.md "Profile background"): the art is a calm SKY above and a GROUND STRIP below. Everything with detail
 * (houses, trees, hay, palms, flowers, snow banks, the horizon) stands only in the strip, which sits under the last row of the header's content,
 * so the search field, the tabs, the title and the avatar never lie on it. The sky keeps only soft, dim, slow things. All values are canvas pixels.
 */
export interface Lay {
  /** Height of the ground strip at the bottom of the box. */
  g: number;
  /** The lowest `soft` pixels of the box are faded out by the caller (a header that blends into the list below); 0 = a hard edge (a card). */
  soft: number;
}
/** The nominal strip height in CSS px: ground pieces are drawn for it and scale with `g / GROUND_NOM`. */
export const GROUND_NOM = 44;
/** The default layout (a thumbnail, a test): the strip is the lower 30 % of the box, no fade. */
export const defaultLay = (h: number): Lay => ({ g: Math.max(8, Math.round(h * 0.3)), soft: 0 });
/** The pieces of a layout every scene needs: the scale `s`, the strip top `y0`, the foot line `yb` where things stand, the tallest thing that fits `H`. */
export function ground(h: number, lay: Lay): { s: number; y0: number; yb: number; H: number } {
  const s = Math.max(0.35, lay.g / GROUND_NOM);
  const y0 = h - lay.g;
  const yb = lay.soft > 0 ? h - lay.soft : h - lay.g * 0.12; // things stand where the fade has not begun yet
  return { s, y0, yb, H: yb - y0 };
}
/** Erases the lowest `soft` pixels of a sprite towards the bottom edge (a header that melts into the list below). Call it last when painting the ground. */
export function fadeFoot(c: CanvasRenderingContext2D, w: number, h: number, soft: number): void {
  if (soft <= 0) return;
  const g = c.createLinearGradient(0, h - soft, 0, h);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,0,0,1)');
  c.globalCompositeOperation = 'destination-out';
  c.fillStyle = g;
  c.fillRect(0, h - soft, w, soft);
  c.globalCompositeOperation = 'source-over';
}
/** A soft ground band: its top edge is a slow wave around `y`, filled down to the bottom of the box. */
export function band(c: CanvasRenderingContext2D, w: number, h: number, y: number, amp: number, color: string, ph = 0, waves = 1.2): void {
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(0, h);
  for (let x = 0; x <= w + 4; x += 4) c.lineTo(x, y + amp * sin((x / w) * TAU * waves + ph));
  c.lineTo(w, h);
  c.closePath();
  c.fill();
}
/** n x positions spread over the width with a seeded jitter, kept `margin` away from both edges (nothing is cut off at the header edge). */
export function across(rnd: () => number, n: number, w: number, margin: number): number[] {
  const span = w - 2 * margin;
  return Array.from({ length: n }, (_, i) => margin + ((i + 0.5 + (rnd() - 0.5) * 0.5) / n) * span);
}
/** A scene builder: canvas size, theme kind, seeded random, sprite factory, seed, layout. */
export type Build = (w: number, h: number, dark: boolean, rnd: () => number, mk: MkSprite, seed: number, lay: Lay) => Scene;
/** Per-frame ceiling of primitives (plan: <= 90). */
export const MAX_PRIMS = 90;
/** The moment of the still frame (thumbnails, reduced motion). */
export const STILL_T = 3;

export const TAU = Math.PI * 2;
export const sin = Math.sin;
export const cos = Math.cos;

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

export const fmod = (a: number, b: number): number => ((a % b) + b) % b;
export const unit = (w: number, h: number): number => Math.max(0.5, Math.sqrt(w * h) / 260);
/** A float in [a, b] from the seeded random. */
export const between = (rnd: () => number, a: number, b: number): number => a + (b - a) * rnd();

/** A soft round glow (bright core, long falloff): bulbs, flakes, fireflies, the sun. `rgb` is "r,g,b". */
export function glow(mk: MkSprite, r: number, rgb: string, core = 1): Sprite {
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
export function hill(c: CanvasRenderingContext2D, w: number, h: number, y: number, amp: number, color: string, flip: boolean): void {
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
export const disc = (c: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string): void => {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fill();
};
/** A vertical linear gradient rect over [y0, y1] (stops: [offset, css colour]). */
export const vfill = (c: CanvasRenderingContext2D, x: number, y0: number, wd: number, y1: number, stops: [number, string][]): void => {
  const g = c.createLinearGradient(0, y0, 0, y1);
  for (const [o, col] of stops) g.addColorStop(o, col);
  c.fillStyle = g;
  c.fillRect(x, y0, wd, y1 - y0);
};
/** A puffy cloud made of discs, centred at (cx, cy), `s` = scale in canvas pixels per 1 design unit. */
export const puff = (c: CanvasRenderingContext2D, cx: number, cy: number, s: number, fill: string): void => {
  c.fillStyle = fill;
  c.beginPath(); // one path: the discs are united, so a translucent fill shows no seams
  for (const [dx, dy, r] of [[-30, 4, 14], [-12, -6, 19], [10, -2, 22], [32, 4, 15], [0, 8, 18], [-20, 10, 13], [18, 10, 13]] as const) {
    c.moveTo(cx + (dx + r) * s, cy + dy * s);
    c.arc(cx + dx * s, cy + dy * s, r * s, 0, TAU);
  }
  c.fill();
};
/** A cloud sprite (about 100 x 50 design units). */
export const cloudSprite = (mk: MkSprite, u: number, fill: string, k = 1): Sprite => {
  const wd = Math.ceil(100 * u * k);
  const ht = Math.ceil(52 * u * k);
  return mk(wd, ht, (c) => puff(c, wd / 2, ht * 0.5, u * k, fill));
};
/** An n-pointed star path (not filled) centred at (x, y). */
export const starPath = (c: CanvasRenderingContext2D, x: number, y: number, n: number, ro: number, ri: number, rot = -Math.PI / 2): void => {
  c.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = (i / (n * 2)) * TAU + rot;
    const r = i % 2 === 0 ? ro : ri;
    if (i === 0) c.moveTo(x + cos(a) * r, y + sin(a) * r);
    else c.lineTo(x + cos(a) * r, y + sin(a) * r);
  }
  c.closePath();
};

/** Draws sprite `sp` centred at (x, y) with side `d` and opacity `a`. */
export const blit = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, d: number, a: number): void => {
  ctx.globalAlpha = a;
  ctx.drawImage(sp, x - d / 2, y - d / 2, d, d);
};
/** Draws sprite `sp` (square, side `d`) rotated by `rot`, scaled (sx, 1), centred at (x, y). */
export const blitRot = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, d: number, rot: number, sx: number, a: number): void => {
  const cs = cos(rot);
  const sn = sin(rot);
  ctx.globalAlpha = a;
  ctx.setTransform(cs * sx, sn * sx, -sn, cs, x, y);
  ctx.drawImage(sp, -d / 2, -d / 2, d, d);
};
/** Draws sprite `sp` as a dw x dh rectangle centred at (x, y), rotated by `rot`. Resets the transform. */
export const blitWH = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, dw: number, dh: number, rot: number, a: number): void => {
  const cs = cos(rot);
  const sn = sin(rot);
  ctx.globalAlpha = a;
  ctx.setTransform(cs, sn, -sn, cs, x, y);
  ctx.drawImage(sp, -dw / 2, -dh / 2, dw, dh);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
};
/** Draws sprite `sp` standing on (x, y) (its bottom centre) at dw x dh, swayed by `rot` around that foot: grass, wheat. */
export const blitBase = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, dw: number, dh: number, rot: number, a: number): void => {
  const cs = cos(rot);
  const sn = sin(rot);
  ctx.globalAlpha = a;
  ctx.setTransform(cs, sn, -sn, cs, x, y);
  ctx.drawImage(sp, -dw / 2, -dh, dw, dh);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
};
/** Resets the context to its neutral state at the end of a frame. */
export const rest = (ctx: CanvasRenderingContext2D): void => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
};

/** One drifting thing (leaf, petal, flake): where it starts, how fast it falls and how it sways. */
export interface Faller {
  sp: Sprite;
  x0: number;
  y0: number;
  v: number;
  sc: number;
  amp: number;
  f: number;
  ph: number;
  rs: number;
  flip: number;
  a: number;
  side: number;
}
export interface FallOpts {
  /** fall speed range (screens per second) */
  v: [number, number];
  /** size scale range */
  sc: [number, number];
  /** sway amplitude range (design units) */
  amp: [number, number];
  /** sway frequency range (rad/s) */
  f?: [number, number];
  /** spin range (rad/s), +- */
  rs?: number;
  a?: [number, number];
}
export function fallers(rnd: () => number, n: number, sprites: Sprite[], u: number, o: FallOpts): Faller[] {
  return Array.from({ length: n }, (_, i) => ({
    sp: sprites[i % sprites.length],
    x0: rnd(),
    y0: rnd(),
    v: between(rnd, ...o.v),
    sc: between(rnd, ...o.sc),
    amp: between(rnd, ...o.amp) * u,
    f: between(rnd, ...(o.f ?? [0.45, 0.9])),
    ph: rnd() * TAU,
    rs: (rnd() - 0.5) * 2 * (o.rs ?? 0.9),
    flip: 1.2 + rnd(),
    a: between(rnd, ...(o.a ?? [0.85, 1])),
    side: rnd() < 0.5 ? -1 : 1,
  }));
}
export interface FallDraw {
  d: number;
  /** the loop height in screens (> 1 so things enter from above) */
  span: number;
  /** how far above the top things start (screens) */
  margin: number;
  /** spin the sprite (leaves, petals); otherwise it is only moved (flakes, motes) */
  spin?: boolean;
  /** foreshorten like a turning petal */
  flip?: boolean;
  /** extra push to the side (0 = none) and extra spin with it */
  gust?: number;
  /** +1 falls, -1 rises */
  dir?: 1 | -1;
  /** multiplies the alpha */
  k?: number;
  /** horizontal wind drift, design px per second */
  wind?: number;
}
/**
 * Canvas pixels BELOW the scene box that falling things keep falling through (the overhang of a profile header over the first chat row). mount.ts sets it
 * for the duration of one synchronous draw and resets it, so scenes stay pure functions of (t, size). The fall SPEED in px/s and the count do not change.
 */
export const fallOver = { px: 0 };
export function drawFallers(ctx: CanvasRenderingContext2D, list: Faller[], t: number, w: number, h: number, u: number, o: FallDraw): number {
  const dir = o.dir ?? 1;
  const k = o.k ?? 1;
  const H = h + fallOver.px;
  const tv = (t * h) / H; // the loop is longer in screens, the speed in px stays
  for (const l of list) {
    const p = fmod(l.y0 * o.span + l.v * tv * dir, o.span) - o.margin;
    const y = p * H;
    const x = fmod(l.x0 * w + sin(t * l.f + l.ph) * l.amp + (o.gust ?? 0) * 42 * u * l.sc + (o.wind ?? 0) * u * t, w + 40 * u) - 20 * u;
    if (o.spin) {
      const rot = l.ph + t * l.rs + sin(t * l.f * 1.3) * 0.6 + (o.gust ?? 0) * 1.3 * l.side;
      blitRot(ctx, l.sp, x, y, o.d * l.sc, rot, o.flip ? 0.35 + 0.65 * Math.abs(cos(t * l.flip + l.ph)) : 1, l.a * k);
    } else blit(ctx, l.sp, x, y, o.d * l.sc, l.a * k);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return list.length;
}

/** Twinkling stars: positions fixed, brightness a slow function of t. Returns the count drawn. */
export interface Star {
  x: number;
  y: number;
  d: number;
  f: number;
  ph: number;
}
export const makeStars = (rnd: () => number, n: number, w: number, h: number, ymax: number, u: number, dmin = 3, dmax = 7): Star[] =>
  Array.from({ length: n }, () => ({ x: rnd() * w, y: rnd() * h * ymax, d: between(rnd, dmin, dmax) * u, f: between(rnd, 0.6, 1.8), ph: rnd() * TAU }));
export const drawStars = (ctx: CanvasRenderingContext2D, sp: Sprite, stars: Star[], t: number, k = 1): number => {
  for (const s of stars) blit(ctx, sp, s.x, s.y, s.d * 2, (0.3 + 0.7 * (0.5 + 0.5 * sin(t * s.f + s.ph))) * k);
  return stars.length;
};
/** A 4-point sparkle sprite (stars, glints). */
export const sparkle = (mk: MkSprite, r: number, rgb: string): Sprite => {
  const s = Math.max(6, Math.ceil(r * 2));
  return mk(s, s, (c) => {
    const m = s / 2;
    const g = c.createRadialGradient(m, m, 0, m, m, m);
    g.addColorStop(0, `rgba(${rgb},1)`);
    g.addColorStop(0.25, `rgba(${rgb},.45)`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, s, s);
    c.fillStyle = `rgb(${rgb})`;
    starPath(c, m, m, 4, m * 0.85, m * 0.12);
    c.fill();
  });
};

/** A butterfly / bird wing pair: draws two mirrored wings flapping, standing at (x, y). `fl` = flap 0..1. Returns primitives (2). */
export const wings = (ctx: CanvasRenderingContext2D, wing: Sprite, x: number, y: number, size: number, fl: number, a: number, rot = 0): number => {
  ctx.globalAlpha = a;
  for (const side of [-1, 1]) {
    ctx.setTransform(side * cos(rot), side * sin(rot), -sin(rot), cos(rot), x, y); // the second wing is the first one mirrored
    ctx.drawImage(wing, 0, -size / 2, size * (0.25 + 0.75 * fl), size);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return 2;
};

const FLASH_CELL = 9.5;
/** Heat lightning: one soft pulse per 9.5 s cell, starting 0..2.5 s into it => 7..12 s apart, 120 ms long, alpha <= 0.35 (at most ~8 flashes/min, never > 3/s). */
export function flashAt(t: number, seed: number): number {
  const k = Math.floor(t / FLASH_CELL);
  const start = k * FLASH_CELL + 2.5 * hash01(k + seed);
  const u = (t - start) / 0.12;
  return u >= 0 && u < 1 ? 0.35 * sin(Math.PI * u) : 0;
}

/** Paints one leaf (kind 0 oval, 1 birch heart, 2 five-lobed maple) of side `d` in colour `col` into a sprite context. */
export function mkLeaf(c: CanvasRenderingContext2D, d: number, kind: number, col: string): void {
  const m = d / 2;
  c.translate(m, m);
  c.fillStyle = col;
  c.beginPath();
  if (kind === 0) {
    c.moveTo(0, -m * 0.92);
    c.bezierCurveTo(m * 0.9, -m * 0.5, m * 0.8, m * 0.5, 0, m * 0.85);
    c.bezierCurveTo(-m * 0.8, m * 0.5, -m * 0.9, -m * 0.5, 0, -m * 0.92);
  } else if (kind === 1) {
    c.moveTo(0, m * 0.9);
    c.bezierCurveTo(m * 1.05, m * 0.2, m * 0.8, -m * 0.9, 0, -m * 0.5);
    c.bezierCurveTo(-m * 0.8, -m * 0.9, -m * 1.05, m * 0.2, 0, m * 0.9);
  } else {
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
}

/** A crescent moon sprite of radius `r` (the bite is cut out of a disc). */
export const crescent = (mk: MkSprite, r: number, col: string): Sprite => {
  const s = Math.ceil(r * 2.2);
  return mk(s, s, (c) => {
    disc(c, s / 2, s / 2, r, col);
    c.globalCompositeOperation = 'destination-out';
    disc(c, s / 2 + r * 0.42, s / 2 - r * 0.2, r * 0.86, '#000');
  });
};
/** A six-armed frost crystal sprite of side `s`. */
export const crystal = (mk: MkSprite, s: number, rgb: string): Sprite =>
  mk(s, s, (c) => {
    const m = s / 2;
    c.translate(m, m);
    c.strokeStyle = `rgba(${rgb},.95)`;
    c.lineCap = 'round';
    c.lineWidth = Math.max(1, s / 16);
    for (let i = 0; i < 6; i++) {
      c.save();
      c.rotate((i / 6) * TAU);
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(0, -m * 0.92);
      for (const k of [0.38, 0.65]) {
        c.moveTo(0, -m * k);
        c.lineTo(m * 0.26 * (1.1 - k * 0.6), -m * (k + 0.2));
        c.moveTo(0, -m * k);
        c.lineTo(-m * 0.26 * (1.1 - k * 0.6), -m * (k + 0.2));
      }
      c.stroke();
      c.restore();
    }
    const g = c.createRadialGradient(0, 0, 0, 0, 0, m * 0.5);
    g.addColorStop(0, `rgba(${rgb},.5)`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.fillRect(-m, -m, s, s);
  });

/** A small gull / crow "v" (wings up); draw it with blitWH and a changing height to flap. */
export const birdSprite = (mk: MkSprite, u: number, col: string): Sprite => {
  const bw = Math.ceil(10 * u);
  const bh = Math.ceil(5 * u);
  return mk(bw, bh, (c) => {
    c.strokeStyle = col;
    c.lineWidth = Math.max(1.2, 1.4 * u);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(0, 5 * u);
    c.quadraticCurveTo(2.5 * u, 0, 5 * u, 3.4 * u);
    c.quadraticCurveTo(7.5 * u, 0, 10 * u, 5 * u);
    c.stroke();
  });
};

/** Draws a cloud sprite (from cloudSprite: 100 : 52) centred at (x, y), `dw` wide, aspect kept. */
export const blitCloud = (ctx: CanvasRenderingContext2D, sp: Sprite, x: number, y: number, dw: number, a: number): void => {
  ctx.globalAlpha = a;
  ctx.drawImage(sp, x - dw / 2, y - dw * 0.26, dw, dw * 0.52);
};
