/** Spring (ADR-016), three variations, each with a light-theme day look and a dark-theme night look. The sky is CSS (profilebg.css). */
import {
  blitCloud, TAU, between, blit, blitBase, blitWH, cloudSprite, cos, crescent, disc, drawFallers, drawStars, fallers, fmod, glow, hill, makeStars, rest, sin, sparkle, unit, wings, type Build, type MkSprite, type Sprite,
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

/* -------------------------- 1: a blossoming sakura branch, petals -------------------------- */

export const spring1: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.82, 0.05, dark ? '#3a3f78' : '#bfe8cf', false);
    hill(c, w, h, 0.9, 0.05, dark ? '#272b5a' : '#97d6b3', true);
    c.strokeStyle = dark ? '#3a2036' : '#7a4b3a';
    c.lineCap = 'round';
    const bw = Math.max(2, 4 * u);
    c.lineWidth = bw;
    c.beginPath();
    c.moveTo(w * 1.02, h * 0.04);
    c.quadraticCurveTo(w * 0.92, h * 0.06, w * 0.86, h * 0.1);
    c.quadraticCurveTo(w * 0.78, h * 0.15, w * 0.72, h * 0.2);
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
  const bloom = dark ? glow(mk, 80 * u, '215,225,255', 0.8) : glow(mk, 80 * u, '255,244,200', 0.85);
  const moon = crescent(mk, 13 * u, '#f4f1ff');
  const pd = Math.ceil(20 * u);
  const ps = [petal(mk, pd, '#ffc4d9'), petal(mk, pd, '#ff9fc0'), petal(mk, pd, '#ffd9e6')];
  const petals = fallers(rnd, 16, ps, u, { v: [0.06, 0.105], sc: [0.7, 1.2], amp: [16, 38], f: [0.45, 0.85], rs: 0.8 });
  const wg = wing(mk, Math.ceil(12 * u), dark ? '#bcd0ff' : '#ffffff', dark ? '#9a8cff' : '#ffa6cf');
  const fly = glow(mk, 8 * u, '255,200,225', 1);
  const flies = fallers(rnd, dark ? 9 : 0, [fly], u, { v: [0.012, 0.03], sc: [0.6, 1.2], amp: [8, 22], f: [0.3, 0.8], a: [0.4, 1] });
  const stars = dark ? makeStars(rnd, 12, w, h, 0.4, u, 2, 4) : [];
  const star = sparkle(mk, 7 * u, '255,240,250');
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, bloom, w * 0.14, h * 0.14, 190 * u, (0.6 + 0.12 * sin(t * 0.45)) * (dark ? 0.9 : 1));
      n++;
      n += drawStars(ctx, star, stars, t);
      ctx.globalAlpha = 1;
      if (dark) {
        ctx.drawImage(moon, w * 0.14 - 14 * u, h * 0.14 - 14 * u, 28 * u, 28 * u);
        n++;
      }
      ctx.drawImage(back, 0, 0);
      n++;
      n += drawFallers(ctx, petals, t, w, h, u, { d: pd, span: 1.25, margin: 0.12, spin: true, flip: true });
      if (dark) n += drawFallers(ctx, flies, t, w, h, u, { d: 14 * u, span: 1, margin: 0, dir: -1, k: 0.5 + 0.5 * Math.abs(sin(t * 0.9)) });
      else {
        // a small butterfly on a lazy loop
        const bx = w * (0.45 + 0.2 * sin(t * 0.21)) + sin(t * 0.9) * 8 * u;
        const by = h * (0.55 + 0.1 * sin(t * 0.33 + 1)) + sin(t * 1.3) * 5 * u;
        n += wings(ctx, wg, bx, by, 11 * u, Math.abs(sin(t * 9)), 0.95);
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a flower meadow with butterflies -------------------------- */

export const spring2: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const flowerCols = dark ? ['#c46a8e', '#d6c36a', '#b0b8e0', '#8a78d0', '#e09a6a'] : ['#ff8fb4', '#ffe36a', '#ffffff', '#b79cff', '#ff9e6b'];
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.7, 0.05, dark ? '#2a4a68' : '#b6e6a8', false);
    hill(c, w, h, 0.8, 0.05, dark ? '#1f3d5c' : '#8fd48f', true);
    hill(c, w, h, 0.9, 0.04, dark ? '#173250' : '#62bd78', false);
    // flowers on the near hill: a stem, a bloom
    for (let i = 0; i < 26; i++) {
      const x = rnd() * w;
      const y = h * (0.9 + 0.09 * rnd());
      const s = (0.7 + 0.6 * rnd()) * u;
      c.strokeStyle = dark ? '#1f6a5a' : '#3f9a55';
      c.lineWidth = Math.max(1, 1.2 * u);
      c.beginPath();
      c.moveTo(x, y + 10 * s);
      c.lineTo(x, y);
      c.stroke();
      blossom(c, x, y, 4.4 * s, flowerCols[Math.floor(rnd() * flowerCols.length)], dark ? '#e8d88a' : '#ffd23a');
    }
  });
  const sun = glow(mk, 100 * u, dark ? '200,215,255' : '255,246,200', 0.9);
  const moon = crescent(mk, 12 * u, '#f4f1ff');
  const stars = dark ? makeStars(rnd, 14, w, h, 0.5, u, 2, 4.5) : [];
  const star = sparkle(mk, 7 * u, '240,245,255');
  const cloud = cloudSprite(mk, u, 'rgba(255,255,255,.85)', 1);
  const fly = [
    { a: dark ? '#9fd0ff' : '#ffb347', b: dark ? '#7a8cff' : '#ff7a59' },
    { a: dark ? '#c9a8ff' : '#fff176', b: dark ? '#8a78e0' : '#f6b73c' },
    { a: dark ? '#9ff0e0' : '#9ad7ff', b: dark ? '#6fb8e8' : '#6a8cff' },
  ].map((c) => wing(mk, Math.ceil(12 * u), c.a, c.b));
  const aura = glow(mk, 14 * u, '190,220,255', 0.8);
  const paths = [0, 1, 2].map((i) => ({ x: 0.28 + 0.22 * i, y: 0.4 + 0.12 * i, ax: 0.14 + 0.04 * i, ay: 0.07 + 0.02 * i, f: 0.2 + 0.07 * i, ph: rnd() * TAU }));
  const blade = mk(Math.ceil(6 * u), Math.ceil(26 * u), (c) => {
    c.fillStyle = dark ? '#1d6a55' : '#3d9a52';
    const bw = Math.ceil(6 * u);
    const bh = Math.ceil(26 * u);
    c.beginPath();
    c.moveTo(0, bh);
    c.quadraticCurveTo(bw * 0.4, bh * 0.4, bw * 0.55, 0);
    c.quadraticCurveTo(bw * 0.9, bh * 0.45, bw, bh);
    c.closePath();
    c.fill();
  });
  const grass = Array.from({ length: 22 }, (_, i) => ({ x: ((i + 0.5 + 0.4 * (rnd() - 0.5)) / 22) * w, s: between(rnd, 0.8, 1.5), f: between(rnd, 0.8, 1.4), ph: rnd() * TAU }));
  const bw = Math.ceil(6 * u);
  const bh = Math.ceil(26 * u);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sun, w * 0.82, h * 0.2, 260 * u, 0.75 + 0.1 * sin(t * 0.4));
      n++;
      n += drawStars(ctx, star, stars, t);
      ctx.globalAlpha = 1;
      if (dark) {
        ctx.drawImage(moon, w * 0.82 - 13 * u, h * 0.2 - 13 * u, 26 * u, 26 * u);
        n++;
      } else
        for (const [i, cx, cy] of [[0, 0.2, 0.2], [1, 0.58, 0.14]] as const) {
          blitCloud(ctx, cloud, fmod(cx * w + t * (4 + i * 2) * u, w + 140 * u) - 70 * u, cy * h, 100 * u, 0.9);
          n++;
        }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      paths.forEach((p, i) => {
        const x = w * (p.x + p.ax * sin(t * p.f + p.ph)) + sin(t * 0.9 + i) * 8 * u;
        const y = h * (p.y + p.ay * sin(t * p.f * 1.6 + p.ph + 1)) + sin(t * 1.3 + i) * 5 * u;
        if (dark) {
          blit(ctx, aura, x, y, 40 * u, 0.6);
          n++;
        }
        n += wings(ctx, fly[i], x, y, 12 * u, Math.abs(sin(t * (8 + i) + i)), 0.97, sin(t * p.f + p.ph) * 0.3);
      });
      for (const g of grass) {
        blitBase(ctx, blade, g.x, h * 1.0, bw * g.s * 1.2, bh * g.s * 1.2, sin(t * g.f + g.ph + (g.x / w) * 4) * 0.12, 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: soft rain, a rainbow, ripples -------------------------- */

export const spring3: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const bands = ['#ff6b6b', '#ffa94d', '#ffe066', '#69db7c', '#4dabf7', '#748ffc', '#b197fc'];
  const bow = mk(w, h, (c) => {
    const cx = w * 0.46;
    const cy = h * 1.25;
    const R = h * 1.05;
    const bwd = Math.max(2, h * 0.035);
    c.lineWidth = bwd;
    bands.forEach((col, i) => {
      c.strokeStyle = col;
      c.beginPath();
      c.arc(cx, cy, R - i * bwd * 0.92, Math.PI * 1.06, Math.PI * 1.94);
      c.stroke();
    });
  });
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.82, 0.05, dark ? '#1c4a52' : '#9ad8a4', false);
    hill(c, w, h, 0.91, 0.04, dark ? '#10343e' : '#6ec486', true);
    // a few leafy sprouts
    for (let i = 0; i < 7; i++) {
      const x = rnd() * w;
      const y = h * (0.93 + 0.05 * rnd());
      c.fillStyle = dark ? '#2f8a70' : '#3fa65e';
      for (const sx of [-1, 1]) {
        c.beginPath();
        c.ellipse(x + sx * 3.4 * u, y - 2 * u, 3.8 * u, 1.9 * u, sx * -0.6, 0, TAU);
        c.fill();
      }
    }
  });
  const cl = cloudSprite(mk, u, dark ? 'rgba(70,90,130,.92)' : 'rgba(255,255,255,.92)', 1.5);
  const cl2 = cloudSprite(mk, u, dark ? 'rgba(52,70,108,.9)' : 'rgba(228,238,248,.92)', 1.2);
  const dw = Math.max(1, Math.ceil(1.5 * u));
  const dl = Math.ceil(14 * u);
  const drop = mk(dw + 2, dl, (c) => {
    const g = c.createLinearGradient(0, 0, 0, dl);
    const rc = dark ? '170,200,255' : '255,255,255';
    g.addColorStop(0, `rgba(${rc},0)`);
    g.addColorStop(1, `rgba(${rc},${dark ? 0.8 : 0.9})`);
    c.fillStyle = g;
    c.fillRect(1, 0, dw, dl);
  });
  const drops = Array.from({ length: 38 }, () => ({ x: rnd(), y: rnd(), v: between(rnd, 0.9, 1.4), s: between(rnd, 0.7, 1.3) }));
  const ring = mk(Math.ceil(40 * u), Math.ceil(40 * u), (c) => {
    const s = Math.ceil(40 * u);
    c.strokeStyle = dark ? 'rgba(170,205,255,.9)' : 'rgba(255,255,255,.95)';
    c.lineWidth = Math.max(1, 1.6 * u);
    c.beginPath();
    c.arc(s / 2, s / 2, s * 0.44, 0, TAU);
    c.stroke();
  });
  const ripples = Array.from({ length: 6 }, (_, i) => ({ x: (0.1 + 0.16 * i + 0.05 * rnd()) * w, y: h * (0.92 + 0.06 * rnd()), ph: rnd(), f: between(rnd, 0.35, 0.55), i }));
  const slant = 0.2;
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = (dark ? 0.32 : 0.62) + 0.1 * sin(t * 0.3);
      ctx.drawImage(bow, 0, 0);
      n++;
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      blitCloud(ctx, cl, fmod(w * 0.25 + t * 3 * u, w + 200 * u) - 100 * u, h * 0.12, 160 * u, 1);
      blitCloud(ctx, cl2, fmod(w * 0.75 + t * 2 * u, w + 200 * u) - 100 * u, h * 0.2, 130 * u, 1);
      n += 2;
      for (const d of drops) {
        const p = fmod(d.y + d.v * t * 0.55, 1.15);
        const y = (p - 0.08) * h;
        blitWH(ctx, drop, d.x * w + (1 - p) * h * slant * 1.5 - y * slant, y, (dw + 2) * d.s, dl * d.s, slant, 0.85);
        n++;
      }
      for (const r of ripples) {
        const p = fmod(t * r.f + r.ph, 1);
        blitWH(ctx, ring, r.x, r.y, (6 + 30 * p) * u, (6 + 30 * p) * u * 0.34, 0, 0.8 * (1 - p));
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
