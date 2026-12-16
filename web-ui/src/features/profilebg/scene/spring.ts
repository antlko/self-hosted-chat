/**
 * Spring (ADR-016), three variations, each with a light-theme day look and a dark-theme night look. The sky is CSS (profilebg.css). Layout contract (kit.ts `Lay`):
 * the sky holds only dim, soft, slow things; every silhouette (blossom trees, meadow, flowers, hills, the rainbow's feet) stands in the ground strip at the bottom.
 */
import {
  across, band, blit, blitBase, blitCloud, blitWH, cloudSprite, cos, crescent, disc, drawFallers, drawStars, fadeFoot, fallers, fmod, glow, ground, makeStars, rest, sin, sparkle, TAU, between, wings, type Build, type MkSprite, type Sprite,
} from './kit';

/** A petal sprite (a heart-shaped sakura petal with a pale vein). */
function petal(mk: MkSprite, pd: number, col: string): Sprite {
  return mk(pd, pd, (c) => {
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
}
/** One butterfly wing (the other is its mirror): `a` is the big upper lobe colour, `b` the lower one. */
function wing(mk: MkSprite, ws: number, a: string, b: string): Sprite {
  return mk(ws, ws, (c) => {
    c.fillStyle = a;
    c.beginPath();
    c.ellipse(ws * 0.5, ws * 0.38, ws * 0.48, ws * 0.3, -0.5, 0, TAU);
    c.fill();
    c.fillStyle = b;
    c.beginPath();
    c.ellipse(ws * 0.45, ws * 0.72, ws * 0.3, ws * 0.2, 0.5, 0, TAU);
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.55)';
    c.beginPath();
    c.arc(ws * 0.62, ws * 0.34, ws * 0.06, 0, TAU);
    c.fill();
  });
}
/** A five-petal blossom. */
function blossom(c: CanvasRenderingContext2D, x: number, y: number, r: number, col: string, eye = '#ffe27a'): void {
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    disc(c, x + cos(a) * r * 0.62, y + sin(a) * r * 0.62, r * 0.55, col);
  }
  disc(c, x, y, r * 0.3, eye);
}

/* -------------------------- 1: a blossoming sakura tree, petals -------------------------- */

export const spring1: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const pinks = ['#ffc2d8', '#ff9fc0', '#ffd9e6'];
  const tree = (c: CanvasRenderingContext2D, x: number, base: number, TH: number): void => {
    const th = TH * 0.45;
    const R = TH * 0.3;
    c.strokeStyle = dark ? '#3a2036' : '#7a4b3a';
    c.lineCap = 'round';
    c.lineWidth = Math.max(2, 3.4 * s * (TH / H));
    c.beginPath();
    c.moveTo(x, base);
    c.quadraticCurveTo(x + 2 * s, base - th * 0.6, x - 1 * s, base - th - R * 0.3);
    c.stroke();
    const cy = base - th - R * 0.55;
    for (const [dx, dy, k, ci] of [[-1, 0.3, 0.78, 0], [1, 0.34, 0.76, 1], [0, -0.05, 1, 2], [-0.55, -0.5, 0.66, 1], [0.55, -0.5, 0.64, 0], [0, 0.5, 0.7, 0]] as const) disc(c, x + dx * R, cy + dy * R, R * k, pinks[ci]);
    for (let i = 0; i < 9; i++) blossom(c, x + (rnd() - 0.5) * R * 2.1, cy + (rnd() - 0.5) * R * 1.6, 2.6 * s * (TH / H + 0.3), i % 3 === 0 ? '#ff7fae' : '#ffb0cc');
  };
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.4, H * 0.06, dark ? '#3a3f78' : '#bfe8cf', 0.5);
    tree(c, w * 0.52, yb - 2 * s, H * 0.7);
    band(c, w, h, yb - 3 * s, 1.8 * s, dark ? '#272b5a' : '#97d6b3', 2, 1.3);
    tree(c, w * 0.84, yb - 1 * s, H);
    band(c, w, h, yb + 1 * s, 1.2 * s, dark ? '#272b5a' : '#97d6b3', 0.3, 2);
    fadeFoot(c, w, h, lay.soft);
  });
  const bloom = dark ? glow(mk, 60 * s, '215,225,255', 0.5) : glow(mk, 60 * s, '255,244,200', 0.6);
  const moon = crescent(mk, 11 * s, '#f4f1ff');
  const pd = Math.ceil(12 * s);
  const ps = [petal(mk, pd, '#ffc4d9'), petal(mk, pd, '#ff9fc0'), petal(mk, pd, '#ffd9e6')];
  const petals = fallers(rnd, 14, ps, u, { v: [0.06, 0.105], sc: [0.7, 1.2], amp: [16, 38], f: [0.45, 0.85], rs: 0.8 });
  const wg = wing(mk, Math.ceil(10 * s), dark ? '#bcd0ff' : '#ffffff', dark ? '#9a8cff' : '#ffa6cf');
  const fly = glow(mk, 6 * s, '255,200,225', 1);
  const flies = fallers(rnd, dark ? 8 : 0, [fly], u, { v: [0.012, 0.03], sc: [0.6, 1.2], amp: [8, 22], f: [0.3, 0.8], a: [0.35, 0.8] });
  const stars = dark ? makeStars(rnd, Math.max(8, Math.round(w / (44 * s))), w, y0 - 6 * s, 0.95, s, 1.6, 3.4) : [];
  const star = sparkle(mk, 6 * s, '255,240,250');
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, bloom, w * 0.7, 22 * s, 130 * s, (0.6 + 0.1 * sin(t * 0.45)) * (dark ? 0.9 : 1));
      n++;
      n += drawStars(ctx, star, stars, t, 0.7);
      ctx.globalAlpha = 1;
      if (dark) {
        ctx.drawImage(moon, w * 0.7 - 12 * s, 22 * s - 12 * s, 24 * s, 24 * s);
        n++;
      }
      ctx.drawImage(back, 0, 0);
      n++;
      n += drawFallers(ctx, petals, t, w, h, u, { d: pd, span: 1.25, margin: 0.12, spin: true, flip: true, k: 0.55 });
      if (dark) n += drawFallers(ctx, flies, t, w, h, u, { d: 10 * s, span: 1, margin: 0, dir: -1, k: 0.4 + 0.5 * Math.abs(sin(t * 0.9)) });
      else {
        // a small butterfly on a lazy loop over the blossoms
        const bx = w * (0.4 + 0.25 * sin(t * 0.21)) + sin(t * 0.9) * 6 * s;
        const by = y0 + H * (0.25 + 0.15 * sin(t * 0.33 + 1)) + sin(t * 1.3) * 3 * s;
        n += wings(ctx, wg, bx, by, 9 * s, Math.abs(sin(t * 9)), 0.95);
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a flower meadow with butterflies -------------------------- */

export const spring2: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const flowerCols = dark ? ['#c46a8e', '#d6c36a', '#b0b8e0', '#8a78d0', '#e09a6a'] : ['#ff8fb4', '#ffe36a', '#ffffff', '#b79cff', '#ff9e6b'];
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.25, H * 0.05, dark ? '#2a4a68' : '#b6e6a8', 0.3);
    band(c, w, h, y0 + H * 0.5, H * 0.05, dark ? '#1f3d5c' : '#8fd48f', 2.1);
    band(c, w, h, yb - 4 * s, 2 * s, dark ? '#173250' : '#62bd78', 4, 1.4);
    // flowers on the near hill: a stem, a bloom
    const nf = Math.round(w / (11 * s));
    for (let i = 0; i < nf; i++) {
      const x = 6 * s + rnd() * (w - 12 * s);
      const y = yb - 2 * s - rnd() * H * 0.38;
      const sc = (0.75 + 0.5 * rnd()) * s;
      c.strokeStyle = dark ? '#1f6a5a' : '#3f9a55';
      c.lineWidth = Math.max(1, 1 * s);
      c.beginPath();
      c.moveTo(x, y + 6 * sc);
      c.lineTo(x, y);
      c.stroke();
      blossom(c, x, y, 3.2 * sc, flowerCols[Math.floor(rnd() * flowerCols.length)], dark ? '#e8d88a' : '#ffd23a');
    }
    fadeFoot(c, w, h, lay.soft);
  });
  const sun = glow(mk, 60 * s, dark ? '200,215,255' : '255,246,200', 0.6);
  const moon = crescent(mk, 11 * s, '#f4f1ff');
  const stars = dark ? makeStars(rnd, Math.max(8, Math.round(w / (40 * s))), w, y0 - 6 * s, 0.95, s, 1.6, 3.4) : [];
  const star = sparkle(mk, 6 * s, '240,245,255');
  const cloud = cloudSprite(mk, s, 'rgba(255,255,255,.38)', 1);
  const fly = [
    { a: dark ? '#9fd0ff' : '#ffb347', b: dark ? '#7a8cff' : '#ff7a59' },
    { a: dark ? '#c9a8ff' : '#fff176', b: dark ? '#8a78e0' : '#f6b73c' },
    { a: dark ? '#9ff0e0' : '#9ad7ff', b: dark ? '#6fb8e8' : '#6a8cff' },
  ].map((c) => wing(mk, Math.ceil(10 * s), c.a, c.b));
  const aura = glow(mk, 8 * s, '190,220,255', 0.7);
  // butterflies fly low over the meadow (inside the strip), never across the rows above
  const paths = [0, 1, 2].map((i) => ({ x: 0.28 + 0.22 * i, y: 0.3 + 0.1 * i, ax: 0.14 + 0.04 * i, ay: 0.05 + 0.02 * i, f: 0.2 + 0.07 * i, ph: rnd() * TAU }));
  const bwd = Math.ceil(5 * s);
  const bht = Math.ceil(13 * s);
  const blade = mk(bwd, bht, (c) => {
    c.fillStyle = dark ? '#1d6a55' : '#3d9a52';
    c.beginPath();
    c.moveTo(0, bht);
    c.quadraticCurveTo(bwd * 0.4, bht * 0.4, bwd * 0.55, 0);
    c.quadraticCurveTo(bwd * 0.9, bht * 0.45, bwd, bht);
    c.closePath();
    c.fill();
  });
  const ng = Math.round(w / (16 * s));
  const grass = Array.from({ length: ng }, (_, i) => ({ x: ((i + 0.5 + 0.4 * (rnd() - 0.5)) / ng) * w, s: between(rnd, 0.8, 1.4), f: between(rnd, 0.8, 1.4), ph: rnd() * TAU }));
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sun, w * 0.7, 22 * s, 130 * s, 0.6 + 0.08 * sin(t * 0.4));
      n++;
      n += drawStars(ctx, star, stars, t, 0.7);
      ctx.globalAlpha = 1;
      if (dark) {
        ctx.drawImage(moon, w * 0.7 - 11 * s, 22 * s - 11 * s, 22 * s, 22 * s);
        n++;
      } else {
        blitCloud(ctx, cloud, w * 0.64 + sin(t * 0.07) * 0.06 * w, 25 * s, 62 * s, 0.9);
        n++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      paths.forEach((p, i) => {
        const x = w * (p.x + p.ax * sin(t * p.f + p.ph)) + sin(t * 0.9 + i) * 6 * s;
        const y = y0 + H * (p.y + p.ay * sin(t * p.f * 1.6 + p.ph + 1)) + sin(t * 1.3 + i) * 3 * s;
        if (dark) {
          blit(ctx, aura, x, y, 20 * s, 0.45);
          n++;
        }
        n += wings(ctx, fly[i], x, y, 10 * s, Math.abs(sin(t * (8 + i) + i)), 0.97, sin(t * p.f + p.ph) * 0.3);
      });
      for (const g of grass) {
        blitBase(ctx, blade, g.x, yb - 0.5 * s, bwd * g.s * 1.2, bht * g.s * 1.2, sin(t * g.f + g.ph + (g.x / w) * 4) * 0.12, 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: soft rain, a rainbow, ripples -------------------------- */

export const spring3: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const bands = ['#ff6b6b', '#ffa94d', '#ffe066', '#69db7c', '#4dabf7', '#748ffc', '#b197fc'];
  // a low, wide rainbow behind the hills: only its top rises into the strip, its feet vanish behind the ground
  const bow = mk(w, h, (c) => {
    const R = w * 0.56;
    const cx = w * 0.5;
    const cy = y0 + H * 0.1 + R;
    const bwd = Math.max(1.6, 2.4 * s);
    c.lineWidth = bwd;
    bands.forEach((col, i) => {
      c.strokeStyle = col;
      c.beginPath();
      c.arc(cx, cy, R - i * bwd * 0.92, Math.PI * 1.02, Math.PI * 1.98);
      c.stroke();
    });
  });
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.5, H * 0.06, dark ? '#2a6a70' : '#9ad8a4', 0.6);
    band(c, w, h, yb - 2 * s, 1.8 * s, dark ? '#1c5058' : '#6ec486', 2.2, 1.4);
    // a few leafy sprouts
    const ns = Math.max(5, Math.round(w / (50 * s)));
    for (const x of across(rnd, ns, w, 10 * s)) {
      const y = yb - 1 * s - rnd() * H * 0.2;
      c.fillStyle = dark ? '#58d0a0' : '#3fa65e';
      for (const sx of [-1, 1]) {
        c.beginPath();
        c.ellipse(x + sx * 3 * s, y - 1.6 * s, 3.2 * s, 1.6 * s, sx * -0.6, 0, TAU);
        c.fill();
      }
    }
    fadeFoot(c, w, h, lay.soft);
  });
  const cl = cloudSprite(mk, s, dark ? 'rgba(70,90,130,.5)' : 'rgba(255,255,255,.28)', 1);
  const cl2 = cloudSprite(mk, s, dark ? 'rgba(52,70,108,.45)' : 'rgba(228,238,248,.26)', 0.8);
  const dw = Math.max(1, Math.ceil(1.2 * s));
  const dl = Math.ceil(10 * s);
  const drop = mk(dw + 2, dl, (c) => {
    const g = c.createLinearGradient(0, 0, 0, dl);
    const rc = dark ? '170,200,255' : '255,255,255';
    g.addColorStop(0, `rgba(${rc},0)`);
    g.addColorStop(1, `rgba(${rc},${dark ? 0.7 : 0.8})`);
    c.fillStyle = g;
    c.fillRect(1, 0, dw, dl);
  });
  const nd = Math.min(32, Math.max(18, Math.round(w / (12 * s))));
  const drops = Array.from({ length: nd }, () => ({ x: rnd(), y: rnd(), v: between(rnd, 0.9, 1.4), s: between(rnd, 0.7, 1.2) }));
  const rs = Math.ceil(30 * s);
  const ring = mk(rs, rs, (c) => {
    c.strokeStyle = dark ? 'rgba(170,205,255,.9)' : 'rgba(255,255,255,.95)';
    c.lineWidth = Math.max(1, 1.3 * s);
    c.beginPath();
    c.arc(rs / 2, rs / 2, rs * 0.44, 0, TAU);
    c.stroke();
  });
  const ripples = across(rnd, 6, w, 14 * s).map((x, i) => ({ x, y: yb - 1 * s - rnd() * 4 * s, ph: rnd(), f: between(rnd, 0.35, 0.55), i }));
  const slant = 0.2;
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blitCloud(ctx, cl, w * (0.74 + 0.08 * sin(t * 0.05)), 25 * s, 66 * s, 1);
      blitCloud(ctx, cl2, w * (0.58 + 0.06 * sin(t * 0.04 + 2)), 30 * s, 50 * s, 1);
      n += 2;
      ctx.globalAlpha = (dark ? 0.5 : 0.56) + 0.08 * sin(t * 0.3);
      ctx.drawImage(bow, 0, 0);
      n++;
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      for (const d of drops) {
        const p = fmod(d.y + d.v * t * 0.55, 1.15);
        const y = (p - 0.08) * h;
        blitWH(ctx, drop, d.x * w + (1 - p) * h * slant * 1.5 - y * slant, y, (dw + 2) * d.s, dl * d.s, slant, 0.7);
        n++;
      }
      for (const r of ripples) {
        const p = fmod(t * r.f + r.ph, 1);
        blitWH(ctx, ring, r.x, r.y, (4 + 22 * p) * s, (4 + 22 * p) * s * 0.34, 0, 0.8 * (1 - p));
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
