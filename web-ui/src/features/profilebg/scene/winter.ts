/** Winter (ADR-016), three variations, each with a light-theme bright day look and a dark-theme night look. The sky is CSS (profilebg.css). */
import {
  blitCloud, blit, cloudSprite, crescent, crystal, disc, drawFallers, drawStars, fallers, glow, hill, makeStars, rest, sin, sparkle, starPath, unit, type Build, type Sprite,
} from './kit';

const bulbCols = ['255,206,92', '255,120,150', '120,220,255', '255,160,70', '170,255,170'];

/** A snowy fir: four tiers with a snow cap on each, optional baubles. */
function fir(c: CanvasRenderingContext2D, rnd: () => number, u: number, x: number, base: number, H: number, Wd: number, body: string, orn: boolean): void {
  c.fillStyle = '#3a2418';
  c.fillRect(x - Wd * 0.06, base - H * 0.1, Wd * 0.12, H * 0.12);
  const th = H * 0.38;
  for (let k = 0; k < 4; k++) {
    const top = base - H + (k * (H * 0.9 - th)) / 3;
    const hw = Wd * (0.34 + 0.2 * k);
    c.fillStyle = body;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + hw, top + th);
    c.quadraticCurveTo(x, top + th * 0.86, x - hw, top + th);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.9)';
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + hw * 0.5, top + th * 0.5);
    c.quadraticCurveTo(x + hw * 0.25, top + th * 0.38, x, top + th * 0.52);
    c.quadraticCurveTo(x - hw * 0.25, top + th * 0.38, x - hw * 0.5, top + th * 0.5);
    c.closePath();
    c.fill();
    if (orn)
      for (let j = 0; j < 2; j++) {
        const yy = top + th * (0.62 + 0.18 * j);
        const half = (hw * (yy - top)) / th;
        disc(c, x + (rnd() * 2 - 1) * half * 0.62, yy, Math.max(1.2, 2.1 * u), `rgb(${bulbCols[Math.floor(rnd() * 5)]})`);
      }
  }
}

/* -------------------------- 1: Christmas trees and a garland -------------------------- */

export const winter1: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const garland = (x: number): number => h * 0.035 + h * 0.07 * Math.abs(sin((x / w) * 3 * Math.PI));
  const fx = w * 0.8;
  const base = h * 0.93;
  const FH = Math.min(h * 0.74, 150 * u);
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.8, 0.05, dark ? '#7f9fd0' : '#bcd9f3', false);
    fir(c, rnd, u, w * 0.62, h * 0.88, FH * 0.55, FH * 0.38, dark ? '#17405a' : '#3b8c78', false);
    hill(c, w, h, 0.9, 0.04, dark ? '#e9f2ff' : '#ffffff', true);
    fir(c, rnd, u, fx, base, FH, FH * 0.62, dark ? '#0f3a44' : '#1f7a4a', true);
    c.strokeStyle = dark ? 'rgba(10,20,50,.7)' : 'rgba(70,45,35,.7)';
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
    starPath(c, m, m, 4, m * 0.62, m * 0.2);
    c.fill();
  });
  const sun = glow(mk, 90 * u, '255,244,200', 0.8);
  const flake = glow(mk, 8 * u, '255,255,255', 1);
  const flakes = fallers(rnd, 40, [flake], u, { v: [0.045, 0.15], sc: [0.5, 1.2], amp: [6, 24], f: [0.4, 0.9], a: [0.6, 0.95] });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!dark) {
        blit(ctx, sun, w * 0.16, h * 0.2, 240 * u, 0.7 + 0.1 * sin(t * 0.4));
        n++;
      }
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
      n += drawFallers(ctx, flakes, t, w, h, u, { d: 10 * u, span: 1.1, margin: 0.05, k: dim });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a snowy village, windows glowing, smoke from the chimneys -------------------------- */

export const winter2: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const P = dark
    ? { far: '#1c2a58', farRoof: '#cfdcff', wall: ['#141c40', '#10173a', '#192350'], roof: '#e4edff', win: '#ffd67a', hill: '#2a3a74', snow: '#c9d8ff', ground: '#dfe8ff' }
    : { far: '#b7c9ee', farRoof: '#ffffff', wall: ['#c0768a', '#7aa3c9', '#d99a6c'], roof: '#ffffff', win: '#ffe6a0', hill: '#dce8fb', snow: '#ffffff', ground: '#ffffff' };
  const houses = [
    { x: 0.1, wd: 34, ht: 24, ch: 0.7, win: [0.3, 0.72] },
    { x: 0.34, wd: 46, ht: 32, ch: 0.28, win: [0.25, 0.55, 0.8] },
    { x: 0.62, wd: 40, ht: 27, ch: 0.62, win: [0.3, 0.7] },
    { x: 0.86, wd: 32, ht: 23, ch: 0.3, win: [0.5] },
  ];
  const winPos: { x: number; y: number }[] = [];
  const smokes: { x: number; y: number }[] = [];
  const back = mk(w, h, (c) => {
    // far houses
    hill(c, w, h, 0.76, 0.04, P.hill, false);
    for (const fx of [0.22, 0.47, 0.74, 0.95]) {
      const bw = 18 * u;
      const bh = 12 * u;
      const bx = w * fx;
      const by = h * 0.8;
      c.fillStyle = P.far;
      c.fillRect(bx - bw / 2, by - bh, bw, bh);
      c.fillStyle = P.farRoof;
      c.beginPath();
      c.moveTo(bx - bw * 0.62, by - bh);
      c.lineTo(bx, by - bh - 9 * u);
      c.lineTo(bx + bw * 0.62, by - bh);
      c.closePath();
      c.fill();
    }
    hill(c, w, h, 0.86, 0.04, P.ground, true);
    houses.forEach((H, i) => {
      const bx = w * H.x;
      const by = h * 0.93;
      const bw = H.wd * u;
      const bh = H.ht * u;
      c.fillStyle = P.wall[i % 3];
      c.fillRect(bx - bw / 2, by - bh, bw, bh);
      // chimney
      c.fillRect(bx - bw / 2 + bw * H.ch - 2.5 * u, by - bh - 16 * u, 5 * u, 11 * u);
      smokes.push({ x: bx - bw / 2 + bw * H.ch, y: by - bh - 17 * u });
      // roof with a snow cap
      c.fillStyle = dark ? '#0b1030' : '#8a4a52';
      c.beginPath();
      c.moveTo(bx - bw * 0.62, by - bh);
      c.lineTo(bx, by - bh - 17 * u);
      c.lineTo(bx + bw * 0.62, by - bh);
      c.closePath();
      c.fill();
      c.fillStyle = P.roof;
      c.beginPath();
      c.moveTo(bx - bw * 0.62, by - bh);
      c.lineTo(bx, by - bh - 17 * u);
      c.lineTo(bx + bw * 0.62, by - bh);
      c.quadraticCurveTo(bx + bw * 0.3, by - bh - 4 * u, bx, by - bh - 6 * u);
      c.quadraticCurveTo(bx - bw * 0.3, by - bh - 4 * u, bx - bw * 0.62, by - bh);
      c.closePath();
      c.fill();
      // windows
      for (const wf of H.win) {
        const wx = bx - bw / 2 + bw * wf;
        const wy = by - bh * 0.62;
        c.fillStyle = P.win;
        c.fillRect(wx - 3 * u, wy - 3 * u, 6 * u, 6.5 * u);
        c.fillStyle = dark ? 'rgba(10,15,40,.55)' : 'rgba(120,70,60,.5)';
        c.fillRect(wx - 0.4 * u, wy - 3 * u, 0.8 * u, 6.5 * u);
        winPos.push({ x: wx, y: wy });
      }
      // door
      c.fillStyle = dark ? '#0a0e28' : '#6a3a3a';
      c.fillRect(bx - 2.2 * u + bw * 0.1, by - 9 * u, 4.4 * u, 9 * u);
    });
    // a fence of snow in front
    hill(c, w, h, 0.97, 0.02, P.snow, false);
  });
  const lit = glow(mk, 12 * u, '255,200,100', 0.85);
  const smoke = glow(mk, 16 * u, dark ? '200,215,255' : '255,255,255', 0.9);
  const moon = crescent(mk, 15 * u, '#fff4d0');
  const moonGlow = glow(mk, 60 * u, '255,244,200', 0.55);
  const starSp = sparkle(mk, 8 * u, '255,250,225');
  const stars = dark ? makeStars(rnd, 16, w, h, 0.4, u, 2, 5) : [];
  const cloud = cloudSprite(mk, u, 'rgba(255,255,255,.5)', 1.1);
  const flake = glow(mk, 8 * u, '255,255,255', 1);
  const flakes = fallers(rnd, 32, [flake], u, { v: [0.04, 0.12], sc: [0.5, 1.2], amp: [6, 22], f: [0.4, 0.9], a: [0.6, 0.95] });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      if (dark) {
        n += drawStars(ctx, starSp, stars, t);
        blit(ctx, moonGlow, w * 0.78, h * 0.2, 140 * u, 0.8);
        ctx.globalAlpha = 1;
        ctx.drawImage(moon, w * 0.78 - 17 * u, h * 0.2 - 17 * u, 34 * u, 34 * u);
        n += 2;
      } else {
        for (const [i, cx, cy] of [[0, 0.25, 0.2], [1, 0.7, 0.32]] as const) {
          blitCloud(ctx, cloud, ((cx * w + t * (3 + i * 2) * u) % (w + 120 * u)) - 40 * u, cy * h, 110 * u, 0.9);
          n++;
        }
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      if (dark)
        winPos.forEach((p, i) => {
          blit(ctx, lit, p.x, p.y, 34 * u, 0.62 + 0.2 * sin(t * (1.3 + (i % 3) * 0.4) + i * 2));
          n++;
        });
      smokes.forEach((s, i) => {
        for (let k = 0; k < 2; k++) {
          const p = (t * 0.1 + k / 2 + i * 0.23) % 1;
          blit(ctx, smoke, s.x + sin(t * 0.7 + i + k) * 3 * u + p * 14 * u, s.y - p * 34 * u, (7 + 20 * p) * u, 0.55 * (1 - p) * (dark ? 0.8 : 0.95));
          n++;
        }
      });
      n += drawFallers(ctx, flakes, t, w, h, u, { d: 10 * u, span: 1.1, margin: 0.05, k: dark ? 0.9 : 1 });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: aurora ribbons, falling frost crystals -------------------------- */

export const winter3: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const ribbons = (dark
    ? [['90,255,190', 0.5, 0.0], ['120,170,255', 0.62, 2.1], ['255,130,225', 0.7, 4.2]]
    : [['70,215,180', 0.55, 0.0], ['120,160,255', 0.66, 2.1], ['255,130,210', 0.7, 4.2]]) as [string, number, number][];
  const rw = Math.ceil(w * 1.4);
  const rh = Math.ceil(h * 0.78);
  const curtains: Sprite[] = ribbons.map(([rgb, , ph]) =>
    mk(rw, rh, (c) => {
      for (let x = 0; x < rw; x += 2) {
        const f = x / rw;
        const top = rh * (0.22 + 0.14 * sin(f * 7 + ph) + 0.08 * sin(f * 17 + ph * 2));
        const hgt = rh * (0.3 + 0.2 * sin(f * 4.3 + ph * 1.3));
        const g = c.createLinearGradient(0, top, 0, top + hgt);
        g.addColorStop(0, `rgba(${rgb},0)`);
        g.addColorStop(0.55, `rgba(${rgb},${0.34 + 0.2 * sin(f * 11 + ph)})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        c.fillStyle = g;
        c.fillRect(x, top, 2.5, hgt);
      }
    }),
  );
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.8, 0.06, dark ? '#16365a' : '#cfe6f6', false);
    hill(c, w, h, 0.9, 0.05, dark ? '#0b2038' : '#ffffff', true);
    // fir silhouettes
    for (const [fx, k] of [[0.08, 1], [0.15, 0.7], [0.88, 0.9], [0.95, 0.65]] as const) {
      const bx = w * fx;
      const by = h * 0.95;
      const fh = h * 0.42 * k;
      c.fillStyle = dark ? '#051526' : '#8cb8d4';
      for (let i = 0; i < 3; i++) {
        const y0 = by - fh + i * fh * 0.27;
        const hw = fh * (0.16 + 0.09 * i);
        c.beginPath();
        c.moveTo(bx, y0);
        c.lineTo(bx + hw, y0 + fh * 0.4);
        c.lineTo(bx - hw, y0 + fh * 0.4);
        c.closePath();
        c.fill();
      }
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.beginPath();
      c.moveTo(bx, by - fh);
      c.lineTo(bx + fh * 0.1, by - fh + fh * 0.2);
      c.lineTo(bx - fh * 0.1, by - fh + fh * 0.2);
      c.closePath();
      c.fill();
    }
  });
  const starSp = sparkle(mk, 8 * u, dark ? '235,245,255' : '255,255,255');
  const stars = makeStars(rnd, dark ? 22 : 8, w, h, dark ? 0.5 : 0.85, u, 2, 5);
  const cs = Math.ceil(40 * u);
  const crys = fallers(rnd, 9, [crystal(mk, cs, dark ? '190,235,255' : '255,255,255'), crystal(mk, cs, dark ? '220,200,255' : '210,235,255')], u, { v: [0.03, 0.07], sc: [0.5, 1.2], amp: [8, 20], f: [0.3, 0.7], rs: 0.5, a: [0.7, 1] });
  const dot = glow(mk, 6 * u, '255,255,255', 1);
  const dots = fallers(rnd, 20, [dot], u, { v: [0.03, 0.09], sc: [0.5, 1.1], amp: [4, 14], f: [0.4, 0.9], a: [0.5, 0.9] });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      n += drawStars(ctx, starSp, stars, t, dark ? 1 : 0.9);
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
      curtains.forEach((cur, i) => {
        const [, a, ph] = ribbons[i];
        ctx.globalAlpha = (dark ? a : Math.min(1, a * 1.5)) * (0.6 + 0.4 * sin(t * 0.32 + ph));
        ctx.drawImage(cur, -w * 0.2 + sin(t * 0.09 + ph) * 36 * u, h * 0.02 + sin(t * 0.13 + ph) * 5 * u);
        n++;
      });
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      n += drawFallers(ctx, crys, t, w, h, u, { d: cs, span: 1.2, margin: 0.12, spin: true, flip: true });
      n += drawFallers(ctx, dots, t, w, h, u, { d: 8 * u, span: 1.1, margin: 0.05 });
      rest(ctx);
      return n;
    },
  };
};
