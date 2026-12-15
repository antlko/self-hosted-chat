/** Summer (ADR-016), three variations, each with a light-theme day look and a dark-theme evening / night look. The sky is CSS (profilebg.css). */
import {
  blitCloud, TAU, between, blit, blitBase, blitRot, blitWH, birdSprite, cloudSprite, crescent, disc, drawStars, fmod, flashAt, glow, hash01, hill, makeStars, puff, rest, sin, sparkle, unit, vfill, type Build, type Sprite,
} from './kit';

/* -------------------------- 1: a beach, the sea, a palm, a sailboat -------------------------- */

export const summer1: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const hy = h * 0.6; // the horizon
  const sx = w * (dark ? 0.7 : 0.74);
  const sy = dark ? hy - 3 * u : h * 0.26;
  const px = w * 0.13;
  const py = h * 0.97;
  const ph = h * 0.5;
  const topX = px + 4 * u;
  const topY = py - ph;
  const back = mk(w, h, (c) => {
    if (dark) disc(c, sx, sy, 22 * u, '#ffd9a0');
    else disc(c, sx, sy, 17 * u, '#fffbe0');
    // the sea
    vfill(c, 0, hy, w, h * 0.9, dark ? [[0, '#ff9a6a'], [0.25, '#b24a7a'], [1, '#2a1f5a']] : [[0, '#6fe0e8'], [0.4, '#2fc0d6'], [1, '#1590b8']]);
    // (the sea is painted over the lower half of the setting sun)
    hill(c, w, h, 0.86, 0.03, dark ? '#6a3a5a' : '#f9e2a8', false);
    hill(c, w, h, 0.93, 0.03, dark ? '#4a2a48' : '#f2d28a', true);
    // the palm trunk
    c.strokeStyle = dark ? '#1b0f30' : '#8a5a3a';
    c.lineCap = 'round';
    c.lineWidth = Math.max(2, 4 * u);
    c.beginPath();
    c.moveTo(px, py);
    c.quadraticCurveTo(px + 9 * u, py - ph * 0.55, topX, topY);
    c.stroke();
    disc(c, topX, topY + 2 * u, 3.2 * u, dark ? '#1b0f30' : '#6a3f26');
  });
  const lw = Math.max(1, Math.round(w));
  const foam = mk(lw, Math.ceil(8 * u), (c) => {
    c.strokeStyle = dark ? 'rgba(255,200,180,.55)' : 'rgba(255,255,255,.8)';
    c.lineWidth = Math.max(1, 1.5 * u);
    c.lineCap = 'round';
    c.beginPath();
    for (let x = 0; x <= lw; x += 3) {
      const y = 4 * u + sin((x / lw) * TAU * 4) * 2 * u;
      if (x === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  });
  const fw = Math.ceil(16 * u);
  const frond = mk(fw, Math.ceil(44 * u), (c) => {
    const fh = Math.ceil(44 * u);
    c.fillStyle = dark ? '#1b0f30' : '#2fa159';
    c.beginPath();
    c.moveTo(fw / 2, fh);
    c.quadraticCurveTo(fw * 0.05, fh * 0.55, fw * 0.3, 0);
    c.quadraticCurveTo(fw * 0.95, fh * 0.5, fw / 2, fh);
    c.closePath();
    c.fill();
    if (!dark) {
      c.strokeStyle = 'rgba(255,255,255,.3)';
      c.lineWidth = Math.max(1, u * 0.7);
      c.beginPath();
      c.moveTo(fw / 2, fh);
      c.quadraticCurveTo(fw * 0.4, fh * 0.5, fw * 0.3, u);
      c.stroke();
    }
  });
  const fa = [-2.0, -1.35, -0.65, 0.45, 1.15, 1.85];
  const sunGlow = glow(mk, 130 * u, dark ? '255,170,100' : '255,240,180', 0.95);
  const glint = glow(mk, 10 * u, dark ? '255,200,150' : '255,255,255', 1);
  const glints = Array.from({ length: 9 }, (_, i) => ({ dx: (rnd() - 0.5) * (10 + i * 5) * u, y: hy + (4 + i * 5.2) * u * (h / 200), f: 0.8 + rnd(), ph: rnd() * TAU, d: (10 + i * 2.5) * u }));
  const boat = mk(Math.ceil(26 * u), Math.ceil(26 * u), (c) => {
    c.fillStyle = dark ? '#1b0f30' : '#ffffff';
    c.beginPath();
    c.moveTo(12 * u, 2 * u);
    c.lineTo(12 * u, 16 * u);
    c.lineTo(4 * u, 16 * u);
    c.closePath();
    c.fill();
    c.fillStyle = dark ? '#2a1a40' : '#ff7a59';
    c.beginPath();
    c.moveTo(13.5 * u, 6 * u);
    c.lineTo(13.5 * u, 16 * u);
    c.lineTo(20 * u, 16 * u);
    c.closePath();
    c.fill();
    c.fillStyle = dark ? '#120a22' : '#7a4a30';
    c.beginPath();
    c.moveTo(2 * u, 17.5 * u);
    c.lineTo(23 * u, 17.5 * u);
    c.lineTo(19 * u, 22 * u);
    c.lineTo(6 * u, 22 * u);
    c.closePath();
    c.fill();
  });
  const gull = birdSprite(mk, u, dark ? '#3a2848' : '#ffffff');
  const bw = Math.ceil(10 * u);
  const bh = Math.ceil(5 * u);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sunGlow, sx, sy, 340 * u, (0.8 + 0.1 * sin(t * 0.5)) * (dark ? 0.85 : 0.9));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      // the sun's path on the water
      for (const g of glints) {
        blit(ctx, glint, sx + g.dx + sin(t * 0.6 + g.ph) * 3 * u, g.y, g.d, 0.15 + 0.55 * Math.max(0, sin(t * g.f * 1.6 + g.ph)) ** 2);
        n++;
      }
      for (const i of [0, 1]) {
        const off = fmod(t * (6 + 4 * i) * u, w);
        const yy = hy + (10 + 22 * i) * u * (h / 200);
        ctx.globalAlpha = 0.9 - 0.3 * i;
        ctx.drawImage(foam, off, yy);
        ctx.drawImage(foam, off - lw, yy);
        n += 2;
      }
      blit(ctx, boat, fmod(w * 0.36 + t * 1.6 * u, w + 60 * u) - 30 * u, hy - 8 * u + sin(t * 0.9) * 1.2 * u, 26 * u, 1);
      n++;
      fa.forEach((a, i) => {
        blitBase(ctx, frond, topX, topY + 2 * u, fw * 1.15, 44 * u, a + sin(t * 0.8 + i * 1.3) * 0.045, 1);
        n++;
      });
      for (const [i, gx, gy] of [[0, 0.5, 0.18], [1, 0.58, 0.26]] as const) {
          blitWH(ctx, gull, fmod(gx * w + t * 4 * u * (1 + i * 0.3), w + 40 * u) - 20 * u, gy * h + sin(t * 0.7 + i) * 4 * u, bw * 1.5, bh * 1.5 * (0.35 + 0.65 * Math.abs(sin(t * 3.2 + i))), 0, 0.9);
          n++;
        }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a meadow with fireflies (and distant heat lightning at night) -------------------------- */

export const summer2: Build = (w, h, dark, rnd, mk, seed) => {
  const u = unit(w, h);
  const sx = w * (dark ? 0.66 : 0.2);
  const sy = h * (dark ? 0.7 : 0.62);
  const cloudAt = (c: CanvasRenderingContext2D, fill: string): void => puff(c, w * 0.2, h * 0.2, u, fill);
  const back = mk(w, h, (c) => {
    if (dark) {
      for (let i = 0; i < 12; i++) disc(c, rnd() * w, rnd() * h * 0.3, Math.max(0.8, (0.7 + rnd()) * u), `rgba(255,255,255,${0.35 + 0.35 * rnd()})`);
      cloudAt(c, 'rgba(80,45,120,.55)');
    } else {
      cloudAt(c, 'rgba(255,214,200,.5)');
      puff(c, w * 0.72, h * 0.3, u * 0.8, 'rgba(255,200,190,.4)');
    }
    disc(c, sx, sy, (dark ? 20 : 22) * u, dark ? '#fff1b8' : '#ffe9b0');
    hill(c, w, h, 0.78, 0.05, dark ? '#4a2a66' : '#f08a64', false);
    hill(c, w, h, 0.86, 0.05, dark ? '#2b1745' : '#c65a5a', true);
    hill(c, w, h, 0.93, 0.03, dark ? '#1c0f30' : '#8f3d58', false);
    // a few round bushes on the far hill
    for (const [bx, by, br] of [[0.3, 0.84, 7], [0.37, 0.85, 5.5], [0.78, 0.82, 8]] as const) disc(c, w * bx, h * by, br * u, dark ? '#24153c' : '#a54a5a');
  });
  const lit = mk(w, h, (c) => cloudAt(c, 'rgba(255,215,235,1)'));
  const flashGlow = glow(mk, 70 * u, '255,225,240', 1);
  const sunGlow = glow(mk, 120 * u, dark ? '255,190,110' : '255,200,130', 0.95);
  const fly = glow(mk, 9 * u, '255,252,150', 1);
  const nf = dark ? 16 : 9;
  const flies = Array.from({ length: nf }, () => ({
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
  const bwd = Math.ceil(7 * u);
  const bht = Math.ceil(22 * u);
  const blade = (col: string): Sprite =>
    mk(bwd, bht, (c) => {
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(0, bht);
      c.quadraticCurveTo(bwd * 0.4, bht * 0.4, bwd * 0.5, 0);
      c.quadraticCurveTo(bwd * 0.9, bht * 0.5, bwd, bht);
      c.closePath();
      c.fill();
    });
  const bl = dark ? [blade('#1a0d2e'), blade('#241440')] : [blade('#7a3550'), blade('#a04858')];
  const grass = Array.from({ length: 34 }, (_, i) => ({ sp: bl[i % 2], x: ((i + 0.5 + 0.5 * (rnd() - 0.5)) / 34) * w, s: between(rnd, 0.8, 1.7), f: between(rnd, 0.7, 1.3), ph: rnd() * TAU }));
  const seed2 = glow(mk, 5 * u, '255,250,235', 1);
  const seeds = Array.from({ length: dark ? 0 : 12 }, () => ({ x: rnd(), y: 0.35 + 0.5 * rnd(), a: between(rnd, 6, 18) * u, f: between(rnd, 0.2, 0.5), ph: rnd() * TAU }));
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sunGlow, sx, sy, 300 * u, (0.8 + 0.1 * sin(t * 0.6)) * (dark ? 0.75 : 0.9));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      const fa = dark ? flashAt(t, seed) : 0;
      if (fa > 0) {
        ctx.globalAlpha = fa;
        ctx.drawImage(lit, 0, 0);
        blit(ctx, flashGlow, w * 0.2, h * 0.2, 200 * u, fa);
        n += 2;
      }
      for (const f of flies) {
        const s = sin(t * f.fl + f.p3);
        blit(ctx, fly, f.x0 * w + sin(t * f.f1 + f.p1) * f.ax, f.y0 * h + sin(t * f.f2 + f.p2) * f.ay, f.d * 2, (dark ? 0.25 : 0.12) + (dark ? 0.75 : 0.5) * Math.max(0, s) ** 2);
        n++;
      }
      for (const s of seeds) {
        blit(ctx, seed2, fmod(s.x * w + t * 7 * u, w + 20 * u) - 10 * u, s.y * h + sin(t * s.f + s.ph) * s.a, 9 * u, 0.7);
        n++;
      }
      for (const g of grass) {
        blitBase(ctx, g.sp, g.x, h * 1.01, bwd * g.s * 1.3, bht * g.s * 1.3, sin(t * g.f + g.ph + (g.x / w) * 4) * 0.12, 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: a sunny sky with clouds and a kite (a starry one at night) -------------------------- */

export const summer3: Build = (w, h, dark, rnd, mk, seed) => {
  const u = unit(w, h);
  const sx = w * 0.82;
  const sy = h * 0.24;
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.84, 0.05, dark ? '#1d3a6a' : '#7fd47a', false);
    hill(c, w, h, 0.92, 0.04, dark ? '#13294f' : '#4fb866', true);
  });
  const rs = Math.ceil(150 * u);
  const rays = mk(rs, rs, (c) => {
    const m = rs / 2;
    c.translate(m, m);
    for (let i = 0; i < 12; i++) {
      c.save();
      c.rotate((i / 12) * TAU);
      const g = c.createLinearGradient(0, 0, 0, -m);
      g.addColorStop(0, 'rgba(255,240,170,.7)');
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
  const sunDisc = mk(Math.ceil(46 * u), Math.ceil(46 * u), (c) => disc(c, 23 * u, 23 * u, 16 * u, '#fff6c4'));
  const sunGlow = glow(mk, 100 * u, '255,240,170', 0.95);
  const moon = crescent(mk, 15 * u, '#fff6dc');
  const moonGlow = glow(mk, 80 * u, '215,225,255', 0.6);
  const star = sparkle(mk, 8 * u, '245,248,255');
  const stars = dark ? makeStars(rnd, 20, w, h, 0.55, u, 2, 5) : [];
  const clouds = [0, 1, 2].map((i) => ({ sp: cloudSprite(mk, u, dark ? 'rgba(150,160,230,.55)' : 'rgba(255,255,255,.95)', 1.2 - i * 0.2), x: rnd(), y: [0.22, 0.46, 0.34][i], v: [3, 5, 2.2][i], d: [130, 110, 90][i] * u }));
  const ks = Math.ceil(34 * u);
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
    c.lineWidth = Math.max(1, u * 0.7);
    c.beginPath();
    c.moveTo(m, 0);
    c.lineTo(m, ks);
    c.moveTo(0, m * 0.8);
    c.lineTo(ks, m * 0.8);
    c.stroke();
  });
  const bow = (col: string): Sprite =>
    mk(Math.ceil(8 * u), Math.ceil(8 * u), (c) => {
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(4 * u, 4 * u);
      c.lineTo(0, 0.5 * u);
      c.lineTo(0, 7.5 * u);
      c.closePath();
      c.moveTo(4 * u, 4 * u);
      c.lineTo(8 * u, 0.5 * u);
      c.lineTo(8 * u, 7.5 * u);
      c.closePath();
      c.fill();
    });
  const bows = kc.map((c) => bow(c));
  const aura = glow(mk, 30 * u, '170,230,255', 0.5);
  const gull = birdSprite(mk, u, dark ? '#9aa8e0' : '#ffffff');
  const bw = Math.ceil(10 * u);
  const bh = Math.ceil(5 * u);
  const streak = mk(Math.ceil(60 * u), Math.ceil(3 * u), (c) => {
    const g = c.createLinearGradient(0, 0, 60 * u, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(1, 'rgba(255,255,255,.9)');
    c.fillStyle = g;
    c.fillRect(0, 0, 60 * u, 2 * u);
  });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (dark) {
        n += drawStars(ctx, star, stars, t);
        blit(ctx, moonGlow, sx, sy, 190 * u, 0.85);
        ctx.globalAlpha = 1;
        ctx.drawImage(moon, sx - 16 * u, sy - 16 * u, 32 * u, 32 * u);
        n += 2;
        // a shooting star: every 13 s, 0.7 s long, soft (not a flash)
        const k = Math.floor(t / 13);
        const p = (t - (k * 13 + 4 + 5 * hash01(k + seed))) / 0.7;
        if (p >= 0 && p < 1) {
          blitWH(ctx, streak, w * (0.15 + 0.5 * hash01(k + 77)) + p * 70 * u, h * 0.1 + p * 30 * u, 60 * u, 3 * u, 0.4, 0.8 * sin(p * Math.PI));
          n++;
        }
      } else {
        blit(ctx, sunGlow, sx, sy, 300 * u, 0.9);
        blitRot(ctx, rays, sx, sy, 150 * u, t * 0.08, 1, 0.8 + 0.1 * sin(t * 0.7));
        ctx.globalAlpha = 1;
        ctx.drawImage(sunDisc, sx - 23 * u, sy - 23 * u);
        n += 3;
      }
      for (const c of clouds) {
        blitCloud(ctx, c.sp, fmod(c.x * w + t * c.v * u, w + c.d * 2) - c.d, c.y * h, c.d, 1);
        n++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      // the kite on its string
      const kx = w * 0.46 + sin(t * 0.5) * 16 * u;
      const ky = h * 0.34 + sin(t * 0.8) * 7 * u;
      const rot = sin(t * 0.9) * 0.16;
      ctx.strokeStyle = dark ? 'rgba(220,230,255,.7)' : 'rgba(80,60,60,.7)';
      ctx.lineWidth = Math.max(1, u * 0.8);
      ctx.beginPath();
      ctx.moveTo(w * 0.3, h * 0.97);
      ctx.quadraticCurveTo(w * 0.34 + sin(t * 0.6) * 5 * u, h * 0.6, kx, ky + 14 * u);
      ctx.stroke();
      n++;
      if (dark) {
        blit(ctx, aura, kx, ky, 80 * u, 0.7);
        n++;
      }
      for (let i = 0; i < 5; i++) {
        const k = i + 1;
        blitRot(ctx, bows[i % 4], kx - sin(t * 1.1 - k * 0.7) * 7 * u * (k / 4) - k * 1.5 * u, ky + 18 * u + k * 9 * u, 8 * u, sin(t * 1.4 - k) * 0.5, 1, 1);
        n++;
      }
      blitRot(ctx, kite, kx, ky, ks, rot, 1, 1);
      n++;
      for (const [i, gx, gy] of [[0, 0.1, 0.16], [1, 0.62, 0.12]] as const) {
        blitWH(ctx, gull, fmod(gx * w + t * 5 * u * (1 + i * 0.4), w + 40 * u) - 20 * u, gy * h + sin(t * 0.7 + i) * 4 * u, bw * 1.5, bh * 1.5 * (0.35 + 0.65 * Math.abs(sin(t * 3.4 + i * 2))), 0, 0.9);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
