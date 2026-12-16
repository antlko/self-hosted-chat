/**
 * Summer (ADR-016), three variations, each with a light-theme day look and a dark-theme evening / night look. The sky is CSS (profilebg.css). Layout contract (kit.ts `Lay`):
 * the sky holds only dim, soft, slow things (the sun or moon sits in the free top-right corner of the title row); every silhouette (sea and beach, palm,
 * meadow, hills, low clouds) stands in the ground strip at the bottom.
 */
import {
  across, band, between, birdSprite, blit, blitBase, blitCloud, blitRot, blitWH, cloudSprite, crescent, disc, drawStars, fadeFoot, flashAt, fmod, glow, ground, hash01, makeStars, puff, rest, sin, sparkle, TAU, vfill, type Build, type Sprite,
} from './kit';

/* -------------------------- 1: a beach, the sea, a palm, a sailboat -------------------------- */

export const summer1: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const hy = y0 + H * 0.42; // the horizon: the sea is a band of the strip (the sun never rises above the strip)
  const seaBot = y0 + H * 0.72;
  const sx = w * 0.7;
  const sy = dark ? hy : 22 * s;
  const px = w * 0.12;
  const topY = yb - H * 0.5;
  const topX = px + 3 * s;
  const back = mk(w, h, (c) => {
    if (dark) disc(c, sx, sy, 9 * s, '#ffd9a0');
    else disc(c, sx, sy, 10 * s, '#fffbe0');
    // the sea (painted over the lower half of the setting sun)
    vfill(c, 0, hy, w, seaBot, dark ? [[0, '#ff9a6a'], [0.35, '#b24a7a'], [1, '#3a2a70']] : [[0, '#6fe0e8'], [0.4, '#2fc0d6'], [1, '#1590b8']]);
    band(c, w, h, seaBot - 1 * s, 1.2 * s, dark ? '#6a3a5a' : '#f9e2a8', 0.4, 1.6);
    band(c, w, h, yb - 1.5 * s, 1.4 * s, dark ? '#4a2a48' : '#f2d28a', 2.1, 1.4);
    // the palm trunk
    c.strokeStyle = dark ? '#1b0f30' : '#8a5a3a';
    c.lineCap = 'round';
    c.lineWidth = Math.max(2, 2.8 * s);
    c.beginPath();
    c.moveTo(px, yb);
    c.quadraticCurveTo(px + 6 * s, yb - H * 0.28, topX, topY);
    c.stroke();
    disc(c, topX, topY + 1.2 * s, 2.2 * s, dark ? '#1b0f30' : '#6a3f26');
    fadeFoot(c, w, h, lay.soft);
  });
  const lw = Math.max(1, Math.round(w));
  const fh2 = Math.ceil(6 * s);
  const foam = mk(lw, fh2, (c) => {
    c.strokeStyle = dark ? 'rgba(255,200,180,.55)' : 'rgba(255,255,255,.8)';
    c.lineWidth = Math.max(1, 1.1 * s);
    c.lineCap = 'round';
    c.beginPath();
    for (let x = 0; x <= lw; x += 3) {
      const y = 3 * s + sin((x / lw) * TAU * 4) * 1.4 * s;
      if (x === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  });
  const fw = Math.ceil(10 * s);
  const fh = Math.ceil(H * 0.4);
  const frond = mk(fw, fh, (c) => {
    c.fillStyle = dark ? '#1b0f30' : '#2fa159';
    c.beginPath();
    c.moveTo(fw / 2, fh);
    c.quadraticCurveTo(fw * 0.05, fh * 0.55, fw * 0.3, 0);
    c.quadraticCurveTo(fw * 0.95, fh * 0.5, fw / 2, fh);
    c.closePath();
    c.fill();
  });
  const fa = [-2.2, -1.5, -0.8, 0.8, 1.5, 2.2]; // spread and drooping: the palm stays inside the strip
  const sunGlow = glow(mk, 60 * s, dark ? '255,170,100' : '255,240,180', 0.6);
  const glint = glow(mk, 7 * s, dark ? '255,200,150' : '255,255,255', 1);
  const glints = Array.from({ length: 7 }, (_, i) => ({ dx: (rnd() - 0.5) * (6 + i * 3) * s, y: hy + (2 + i * 2.2) * s, f: 0.8 + rnd(), ph: rnd() * TAU, d: (7 + i * 1.4) * s }));
  const bs = Math.ceil(18 * s);
  const boat = mk(bs, bs, (c) => {
    c.fillStyle = dark ? '#1b0f30' : '#ffffff';
    c.beginPath();
    c.moveTo(8 * s, 1 * s);
    c.lineTo(8 * s, 11 * s);
    c.lineTo(2.8 * s, 11 * s);
    c.closePath();
    c.fill();
    c.fillStyle = dark ? '#2a1a40' : '#ff7a59';
    c.beginPath();
    c.moveTo(9.2 * s, 4 * s);
    c.lineTo(9.2 * s, 11 * s);
    c.lineTo(13.5 * s, 11 * s);
    c.closePath();
    c.fill();
    c.fillStyle = dark ? '#120a22' : '#7a4a30';
    c.beginPath();
    c.moveTo(1.5 * s, 12 * s);
    c.lineTo(15.5 * s, 12 * s);
    c.lineTo(13 * s, 15.5 * s);
    c.lineTo(4 * s, 15.5 * s);
    c.closePath();
    c.fill();
  });
  const gull = birdSprite(mk, s, dark ? '#3a2848' : '#ffffff');
  const bw = Math.ceil(10 * s);
  const bh = Math.ceil(5 * s);
  const boatX = 0.25 + 0.4 * rnd(); // where the boat starts and where the gulls fly (seeded)
  const gullX = [0.4 + 0.2 * rnd(), 0.5 + 0.25 * rnd()];
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (dark) blitWH(ctx, sunGlow, sx, sy, 110 * s, 50 * s, 0, (0.75 + 0.08 * sin(t * 0.5)) * 0.85); // a flat glow: the horizon, not a lamp above the rows
      else blit(ctx, sunGlow, sx, sy, 130 * s, (0.75 + 0.08 * sin(t * 0.5)) * 0.9);
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      // the sun's path on the water
      if (dark)
        for (const g of glints) {
          blit(ctx, glint, sx + g.dx + sin(t * 0.6 + g.ph) * 2 * s, g.y, g.d, 0.15 + 0.5 * Math.max(0, sin(t * g.f * 1.6 + g.ph)) ** 2);
          n++;
        }
      for (const i of [0, 1]) {
        const off = fmod(t * (6 + 4 * i) * s, w);
        const yy = hy + (3 + 6 * i) * s;
        ctx.globalAlpha = 0.85 - 0.3 * i;
        ctx.drawImage(foam, off, yy);
        ctx.drawImage(foam, off - lw, yy);
        n += 2;
      }
      blit(ctx, boat, fmod(w * boatX + t * 1.2 * s, w + 40 * s) - 20 * s, hy - 3 * s + sin(t * 0.9) * 0.8 * s, bs, 1);
      n++;
      fa.forEach((a, i) => {
        blitBase(ctx, frond, topX, topY + 1.5 * s, fw * 1.1, fh, a + sin(t * 0.8 + i * 1.3) * 0.045, 1);
        n++;
      });
      for (const [i, gx, gy] of [[0, gullX[0], 0.08], [1, gullX[1], 0.2]] as const) {
        blitWH(ctx, gull, fmod(gx * w + t * 4 * s * (1 + i * 0.3), w + 40 * s) - 20 * s, y0 + gy * H + sin(t * 0.7 + i) * 2 * s, bw * 1.2, bh * 1.2 * (0.35 + 0.65 * Math.abs(sin(t * 3.2 + i))), 0, 0.85);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a meadow with fireflies (and distant heat lightning at night) -------------------------- */

export const summer2: Build = (w, h, dark, rnd, mk, seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const sx = w * (dark ? 0.7 : 0.22);
  const sy = y0 + H * 0.5; // the low sun (the moon at night) sits on the horizon, half behind the far hill, below the strip's top edge
  const cx = w * 0.72;
  const cy = 20 * s;
  const back = mk(w, h, (c) => {
    if (dark) for (let i = 0; i < 10; i++) disc(c, rnd() * w, rnd() * (y0 - 8 * s), Math.max(0.7, (0.5 + rnd() * 0.7) * s), `rgba(255,255,255,${0.3 + 0.3 * rnd()})`);
    else {
      puff(c, w * 0.7, 22 * s, s * 0.5, 'rgba(255,214,200,.3)');
    }
    disc(c, sx, sy, (dark ? 9 : 10) * s, dark ? '#fff1b8' : '#ffe9b0');
    band(c, w, h, y0 + H * 0.3, H * 0.06, dark ? '#5a3380' : '#f8b47a', 0.3);
    band(c, w, h, y0 + H * 0.55, H * 0.05, dark ? '#3a2060' : '#ec8a80', 2.2);
    // a few round bushes on the far hill
    for (const bx of across(rnd, Math.max(2, Math.round(w / (120 * s))), w, 12 * s)) disc(c, bx, y0 + H * 0.55 + 1.5 * s, (4 + 2.5 * rnd()) * s, dark ? '#3a2266' : '#d27a8a');
    band(c, w, h, yb - 3 * s, 1.8 * s, dark ? '#1c0f30' : '#c8688a', 1.1, 1.4);
    fadeFoot(c, w, h, lay.soft);
  });
  const lit = cloudSprite(mk, s, 'rgba(255,215,235,1)', 0.64);
  const dim = cloudSprite(mk, s, 'rgba(80,45,120,.45)', 0.64);
  const flashGlow = glow(mk, 50 * s, '255,225,240', 1);
  const sunGlow = glow(mk, 60 * s, dark ? '255,190,110' : '255,200,130', 0.6);
  const fly = glow(mk, 7 * s, '255,252,150', 1);
  const nf = dark ? 20 : 8;
  // fireflies drift over the meadow (the strip and a little above it)
  const flies = Array.from({ length: nf }, () => ({
    x0: 0.06 + 0.88 * rnd(),
    y0: y0 + H * (0.0 + 0.8 * rnd()),
    ax: (8 + 16 * rnd()) * s,
    ay: (4 + 8 * rnd()) * s,
    f1: 0.25 + 0.3 * rnd(),
    f2: 0.3 + 0.3 * rnd(),
    p1: rnd() * TAU,
    p2: rnd() * TAU,
    fl: 0.5 + 0.7 * rnd(),
    p3: rnd() * TAU,
    d: (dark ? 12 + 8 * rnd() : 8 + 6 * rnd()) * s,
  }));
  const bwd = Math.ceil(4 * s);
  const bht = Math.ceil(dark ? 13 * s : 8 * s); // soft, short blades by day (no spiky fence)
  const blade = (col: string): Sprite =>
    mk(bwd, bht, (c) => {
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(0, bht);
      c.quadraticCurveTo(bwd * 0.2, bht * 0.4, bwd * 0.5, bht * 0.12);
      c.quadraticCurveTo(bwd * 0.8, bht * 0.4, bwd, bht);
      c.closePath();
      c.fill();
    });
  const bl = dark ? [blade('#33205c'), blade('#442a78')] : [blade('#d8708a'), blade('#e88a92')];
  const ng = Math.min(36, Math.round(w / (dark ? 11 : 16) / s));
  const grass = Array.from({ length: ng }, (_, i) => ({ sp: bl[i % 2], x: ((i + 0.5 + 0.5 * (rnd() - 0.5)) / ng) * w, s: between(rnd, 0.8, 1.5), f: between(rnd, 0.7, 1.3), ph: rnd() * TAU }));
  const seed2 = glow(mk, 4 * s, '255,250,235', 1);
  const seeds = Array.from({ length: dark ? 0 : 8 }, () => ({ x: rnd(), y: y0 + H * (0.05 + 0.7 * rnd()), a: between(rnd, 4, 10) * s, f: between(rnd, 0.2, 0.5), ph: rnd() * TAU }));
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blitWH(ctx, sunGlow, sx, sy, 120 * s, 56 * s, 0, (0.75 + 0.08 * sin(t * 0.6)) * (dark ? 0.75 : 0.9));
      ctx.globalAlpha = 1;
      if (dark) {
        blitCloud(ctx, dim, cx, cy, 64 * s, 1);
        n++;
      }
      ctx.drawImage(back, 0, 0);
      n += 2;
      const fa = dark ? flashAt(t, seed) : 0;
      if (fa > 0) {
        blitCloud(ctx, lit, cx, cy, 64 * s, fa);
        blit(ctx, flashGlow, cx, cy, 100 * s, fa);
        n += 2;
      }
      for (const f of flies) {
        const sn = sin(t * f.fl + f.p3);
        blit(ctx, fly, f.x0 * w + sin(t * f.f1 + f.p1) * f.ax, f.y0 + sin(t * f.f2 + f.p2) * f.ay, f.d * 2, (dark ? 0.3 : 0.1) + (dark ? 0.7 : 0.45) * Math.max(0, sn) ** 2);
        n++;
      }
      for (const sd of seeds) {
        blit(ctx, seed2, fmod(sd.x * w + t * 7 * s, w + 20 * s) - 10 * s, sd.y + sin(t * sd.f + sd.ph) * sd.a, 6 * s, 0.7);
        n++;
      }
      for (const g of grass) {
        blitBase(ctx, g.sp, g.x, yb - 0.5 * s, bwd * g.s * 1.2, bht * g.s * 1.2, sin(t * g.f + g.ph + (g.x / w) * 4) * 0.12, 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: a sunny sky with clouds and a kite (a starry one at night) -------------------------- */

export const summer3: Build = (w, h, dark, rnd, mk, seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const sx = w * 0.82;
  const sy = 22 * s;
  const hx = w * (0.3 + 0.1 * rnd());
  const hy = y0 + H * 0.55;
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.45, H * 0.06, dark ? '#1d3a6a' : '#7fd47a', 0.4);
    // a few round trees on the far hill
    for (const [tx, k] of across(rnd, Math.max(3, Math.round(w / (90 * s))), w, 12 * s).map((x) => [x, 0.7 + 0.5 * rnd()] as const)) {
      const th = H * 0.4 * k;
      c.fillStyle = dark ? '#0f2244' : '#5a8a4a';
      c.fillRect(tx - 0.9 * s, y0 + H * 0.5 - th * 0.5, 1.8 * s, th * 0.6);
      disc(c, tx, y0 + H * 0.5 - th * 0.75, th * 0.6, dark ? '#24488a' : '#3fa05a');
    }
    if (dark) {
      // a distant ridge and a cottage with a lit window on the hill
      band(c, w, h, y0 + H * 0.26, H * 0.07, '#2c5496', 1.7, 0.9);
      for (const [x, k] of [[hx, 1.5], [w * 0.74, 1.1]] as const) {
        c.fillStyle = '#0a1634';
        c.fillRect(x - 5 * k * s, hy - 7 * k * s, 10 * k * s, 7 * k * s);
        c.beginPath();
        c.moveTo(x - 6.5 * k * s, hy - 7 * k * s);
        c.lineTo(x, hy - 12.5 * k * s);
        c.lineTo(x + 6.5 * k * s, hy - 7 * k * s);
        c.closePath();
        c.fill();
        c.fillStyle = '#ffe49a';
        c.fillRect(x - 3.2 * k * s, hy - 5.5 * k * s, 2.6 * k * s, 3 * k * s);
        c.fillRect(x + 0.6 * k * s, hy - 5.5 * k * s, 2.6 * k * s, 3 * k * s);
      }
    }
    band(c, w, h, yb - 3 * s, 1.8 * s, dark ? '#13294f' : '#4fb866', 2.4, 1.4);
    fadeFoot(c, w, h, lay.soft);
  });
  const lamp = glow(mk, 12 * s, '255,210,120', 0.9);
  const flies = Array.from({ length: dark ? 12 : 0 }, () => ({ x: 0.06 + 0.88 * rnd(), y: y0 + H * (0.15 + 0.6 * rnd()), a: (5 + 8 * rnd()) * s, f: 0.3 + 0.4 * rnd(), ph: rnd() * TAU }));
  const rs = Math.ceil(80 * s);
  const rays = mk(rs, rs, (c) => {
    const m = rs / 2;
    c.translate(m, m);
    for (let i = 0; i < 12; i++) {
      c.save();
      c.rotate((i / 12) * TAU);
      const g = c.createLinearGradient(0, 0, 0, -m);
      g.addColorStop(0, 'rgba(255,240,170,.55)');
      g.addColorStop(1, 'rgba(255,240,170,0)');
      c.fillStyle = g;
      c.beginPath();
      c.moveTo(-m * 0.05, -m * 0.2);
      c.lineTo(0, -m);
      c.lineTo(m * 0.05, -m * 0.2);
      c.closePath();
      c.fill();
      c.restore();
    }
  });
  const sunDisc = mk(Math.ceil(26 * s), Math.ceil(26 * s), (c) => disc(c, 13 * s, 13 * s, 8.5 * s, '#fff6c4'));
  const sunGlow = glow(mk, 55 * s, '255,240,170', 0.6);
  const moon = crescent(mk, 10 * s, '#fff6dc');
  const moonGlow = glow(mk, 44 * s, '215,225,255', 0.45);
  const star = sparkle(mk, 6 * s, '245,248,255');
  const stars = dark ? makeStars(rnd, Math.max(10, Math.round(w / (36 * s))), w, y0 - 6 * s, 0.95, s, 1.6, 3.6) : [];
  // clouds: low ones peek over the hills in the strip (opaque, they are scenery); the sky itself stays clear
  const lowClouds = [0, 1, 2].map((i) => ({ sp: cloudSprite(mk, s, dark ? 'rgba(150,160,230,.7)' : 'rgba(255,255,255,.95)', 0.7 - i * 0.1), x: rnd(), y: y0 + H * (0.6 + 0.05 * i), v: [3, 5, 2.2][i], d: [64, 52, 44][i] * s }));
  const ks = Math.ceil(22 * s);
  const kc = dark ? ['#2ec4b6', '#ff7aa8', '#7a8cff', '#ffd166'] : ['#ff5a5f', '#ffd23f', '#3ec1d3', '#ff9f1c'];
  const kite = mk(ks, ks, (c) => {
    const m = ks / 2;
    const pts: [number, number][] = [[m, 0], [ks, m * 0.8], [m, ks], [0, m * 0.8]];
    pts.forEach(([x, y], i) => {
      const [x2, y2] = pts[(i + 1) % 4];
      c.fillStyle = kc[i];
      c.beginPath();
      c.moveTo(m, m * 0.8);
      c.lineTo(x, y);
      c.lineTo(x2, y2);
      c.closePath();
      c.fill();
    });
    c.strokeStyle = 'rgba(255,255,255,.7)';
    c.lineWidth = Math.max(1, s * 0.6);
    c.beginPath();
    c.moveTo(m, 0);
    c.lineTo(m, ks);
    c.moveTo(0, m * 0.8);
    c.lineTo(ks, m * 0.8);
    c.stroke();
  });
  const bs = Math.ceil(5 * s);
  const bow = (col: string): Sprite =>
    mk(bs, bs, (c) => {
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(bs / 2, bs / 2);
      c.lineTo(0, 0.4 * s);
      c.lineTo(0, bs - 0.4 * s);
      c.closePath();
      c.moveTo(bs / 2, bs / 2);
      c.lineTo(bs, 0.4 * s);
      c.lineTo(bs, bs - 0.4 * s);
      c.closePath();
      c.fill();
    });
  const bows = kc.map((c) => bow(c));
  const aura = glow(mk, 20 * s, '170,230,255', 0.4);
  const gull = birdSprite(mk, s, dark ? '#9aa8e0' : '#ffffff');
  const bw = Math.ceil(10 * s);
  const bh = Math.ceil(5 * s);
  const streak = mk(Math.ceil(40 * s), Math.ceil(3 * s), (c) => {
    const g = c.createLinearGradient(0, 0, 40 * s, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(255,255,255,.8)');
    c.fillStyle = g;
    c.fillRect(0, 0, 40 * s, 2 * s);
  });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (dark) {
        n += drawStars(ctx, star, stars, t, 0.7);
        blit(ctx, moonGlow, sx, sy, 100 * s, 0.75);
        ctx.globalAlpha = 1;
        ctx.drawImage(moon, sx - 11 * s, sy - 11 * s, 22 * s, 22 * s);
        n += 2;
        // a shooting star: every 13 s, 0.7 s long, soft (not a flash), high in the sky
        const k = Math.floor(t / 13);
        const p = (t - (k * 13 + 4 + 5 * hash01(k + seed))) / 0.7;
        if (p >= 0 && p < 1) {
          blitWH(ctx, streak, w * (0.15 + 0.5 * hash01(k + 77)) + p * 50 * s, 8 * s + p * 18 * s, 40 * s, 3 * s, 0.4, 0.7 * sin(p * Math.PI));
          n++;
        }
      } else {
        blit(ctx, sunGlow, sx, sy, 120 * s, 0.7);
        blitRot(ctx, rays, sx, sy, 80 * s, t * 0.08, 1, 0.7 + 0.1 * sin(t * 0.7));
        ctx.setTransform(1, 0, 0, 1, 0, 0); // blitRot leaves its rotation on the context
        ctx.globalAlpha = 1;
        ctx.drawImage(sunDisc, sx - 13 * s, sy - 13 * s);
        n += 3;
      }
      for (const c of lowClouds) {
        blitCloud(ctx, c.sp, fmod(c.x * w + t * c.v * s, w + c.d * 2) - c.d, c.y, c.d, 1);
        n++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      if (dark) {
        blit(ctx, lamp, hx, hy - 4 * s, 34 * s, 0.85 + 0.1 * sin(t * 1.9));
        blit(ctx, lamp, w * 0.74, hy - 3 * s, 26 * s, 0.8 + 0.1 * sin(t * 1.4 + 1));
        n++;
        n++;
        for (const f of flies) {
          blit(ctx, lamp, f.x * w + sin(t * f.f + f.ph) * f.a, f.y + sin(t * f.f * 1.3 + f.ph) * 3 * s, 11 * s, 0.25 + 0.7 * Math.max(0, sin(t * 0.9 + f.ph)) ** 2);
          n++;
        }
      }
      // the kite in the free corner of the title row, its string fading out below it
      const kx = w * 0.62 + sin(t * 0.5) * 6 * s;
      const ky = 22 * s + sin(t * 0.8) * 4 * s;
      const rot = sin(t * 0.9) * 0.16;
      const sg = ctx.createLinearGradient(0, ky, 0, ky + 40 * s);
      sg.addColorStop(0, dark ? 'rgba(220,230,255,.6)' : 'rgba(80,60,60,.5)');
      sg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = sg;
      ctx.lineWidth = Math.max(1, s * 0.7);
      ctx.beginPath();
      ctx.moveTo(kx, ky + 8 * s);
      ctx.quadraticCurveTo(kx - 8 * s + sin(t * 0.6) * 3 * s, ky + 24 * s, kx - 4 * s, ky + 40 * s);
      ctx.stroke();
      n++;
      if (dark) {
        blit(ctx, aura, kx, ky, 46 * s, 0.6);
        n++;
      }
      for (let i = 0; i < 4; i++) {
        const k = i + 1;
        blitRot(ctx, bows[i % 4], kx - sin(t * 1.1 - k * 0.7) * 4 * s * (k / 4) - k * 1 * s, ky + 11 * s + k * 5 * s, bs, sin(t * 1.4 - k) * 0.5, 1, 1);
        n++;
      }
      blitRot(ctx, kite, kx, ky, ks, rot, 1, 1);
      n++;
      for (const [i, gx, gy] of [[0, 0.1, 0.1], [1, 0.62, 0.22]] as const) {
        blitWH(ctx, gull, fmod(gx * w + t * 5 * s * (1 + i * 0.4), w + 40 * s) - 20 * s, y0 + gy * H + sin(t * 0.7 + i) * 2 * s, bw * 1.2, bh * 1.2 * (0.35 + 0.65 * Math.abs(sin(t * 3.4 + i * 2))), 0, 0.85);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
