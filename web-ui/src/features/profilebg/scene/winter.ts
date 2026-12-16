/**
 * Winter (ADR-016), three variations, each with a light-theme bright day look and a dark-theme night look. The sky is CSS (profilebg.css). Layout contract (kit.ts `Lay`):
 * the sky holds only dim, soft, slow things; every silhouette (firs, houses, snow banks) stands in the ground strip at the bottom.
 */
import {
  band, blit, blitCloud, cloudSprite, crescent, crystal, disc, drawFallers, drawStars, fadeFoot, fallers, fmod, glow, ground, makeStars, rest, sin, sparkle, starPath, across, type Build, type Sprite,
} from './kit';

const bulbCols = ['255,206,92', '255,120,150', '120,220,255', '255,160,70', '170,255,170'];

/** A snowy fir standing on (x, base): `H` tall, `Wd` wide at the foot; three tiers with a snow cap on each, optional baubles. */
function fir(c: CanvasRenderingContext2D, rnd: () => number, s: number, x: number, base: number, H: number, Wd: number, body: string, orn: boolean): void {
  c.fillStyle = '#3a2418';
  c.fillRect(x - Wd * 0.05, base - H * 0.12, Wd * 0.1, H * 0.14);
  const th = H * 0.46;
  for (let k = 0; k < 3; k++) {
    const top = base - H + (k * (H * 0.9 - th)) / 2;
    const hw = Wd * (0.3 + 0.25 * k);
    c.fillStyle = body;
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + hw, top + th);
    c.quadraticCurveTo(x, top + th * 0.86, x - hw, top + th);
    c.closePath();
    c.fill();
    c.fillStyle = 'rgba(255,255,255,.92)';
    c.beginPath();
    c.moveTo(x, top);
    c.lineTo(x + hw * 0.5, top + th * 0.5);
    c.quadraticCurveTo(x + hw * 0.25, top + th * 0.38, x, top + th * 0.52);
    c.quadraticCurveTo(x - hw * 0.25, top + th * 0.38, x - hw * 0.5, top + th * 0.5);
    c.closePath();
    c.fill();
    if (orn) {
      const yy = top + th * 0.74;
      const half = (hw * (yy - top)) / th;
      for (const sx of [-0.5, 0.45]) disc(c, x + sx * half, yy, Math.max(1.2, 1.7 * s), `rgb(${bulbCols[Math.floor(rnd() * 5)]})`);
    }
  }
}

/** A house: wall, roof with a snow cap, chimney and glowing / plain windows, door. Returns the chimney top. */
function house(c: CanvasRenderingContext2D, s: number, x: number, base: number, bw: number, bh: number, wall: string, roof: string, snow: string, win: string, door: string, ch: number): { x: number; y: number } {
  const rh = bh * 0.72;
  c.fillStyle = wall;
  c.fillRect(x - bw / 2, base - bh, bw, bh);
  const cx = x - bw / 2 + bw * ch;
  c.fillRect(cx - 1.6 * s, base - bh - rh * 0.8, 3.2 * s, rh * 0.7);
  c.fillStyle = roof;
  c.beginPath();
  c.moveTo(x - bw * 0.62, base - bh);
  c.lineTo(x, base - bh - rh);
  c.lineTo(x + bw * 0.62, base - bh);
  c.closePath();
  c.fill();
  c.fillStyle = snow;
  c.beginPath();
  c.moveTo(x - bw * 0.62, base - bh);
  c.lineTo(x, base - bh - rh);
  c.lineTo(x + bw * 0.62, base - bh);
  c.quadraticCurveTo(x + bw * 0.3, base - bh - rh * 0.3, x, base - bh - rh * 0.36);
  c.quadraticCurveTo(x - bw * 0.3, base - bh - rh * 0.3, x - bw * 0.62, base - bh);
  c.closePath();
  c.fill();
  c.fillStyle = win;
  for (const f of [0.28, 0.72]) c.fillRect(x - bw / 2 + bw * f - 1.8 * s, base - bh * 0.7, 3.6 * s, 4 * s);
  c.fillStyle = door;
  c.fillRect(x - 1.5 * s, base - 5.5 * s, 3 * s, 5.5 * s);
  return { x: cx, y: base - bh - rh * 0.85 };
}

/* -------------------------- 1: Christmas trees and a garland -------------------------- */

export const winter1: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const garland = (x: number): number => 4 * s + 6 * s * Math.abs(sin((x / w) * 3 * Math.PI));
  const n = Math.max(4, Math.round(w / (64 * s)));
  const xs = across(rnd, n, w, 10 * s);
  const tall = xs.reduce((m, x, i) => (Math.abs(x - w * 0.82) < Math.abs((xs[m] ?? 0) - w * 0.82) ? i : m), 0);
  const hts = xs.map((_, i) => (i === tall ? H * 0.88 : H * (0.5 + 0.28 * rnd())));
  const fx = xs[tall] ?? w * 0.8;
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.4, H * 0.06, dark ? '#6f93cf' : '#c4dcf2', 0.6);
    xs.forEach((x, i) => {
      if (i === tall) return;
      fir(c, rnd, s, x, yb - 1.5 * s, hts[i], hts[i] * 0.34, dark ? '#17405a' : '#3b8c78', false);
    });
    band(c, w, h, yb - 2.5 * s, 1.8 * s, dark ? '#e6f0ff' : '#ffffff', 2.4, 1.5);
    fir(c, rnd, s, fx, yb - 1 * s, hts[tall] ?? H, (hts[tall] ?? H) * 0.38, dark ? '#0f3a44' : '#1f7a4a', true);
    band(c, w, h, yb + 1.5 * s, 1.2 * s, dark ? '#e6f0ff' : '#ffffff', 0, 2);
    c.strokeStyle = dark ? 'rgba(10,20,50,.55)' : 'rgba(70,45,35,.5)';
    c.lineWidth = Math.max(1, 0.9 * s);
    c.beginPath();
    for (let x = 0; x <= w; x += w / 24) {
      if (x === 0) c.moveTo(x, garland(x));
      else c.lineTo(x, garland(x));
    }
    c.stroke();
    fadeFoot(c, w, h, lay.soft);
  });
  const nb = Math.max(7, Math.round(w / (42 * s)));
  const bulbs = Array.from({ length: nb }, (_, i) => {
    const x = ((i + 0.5) / nb) * w;
    return { x, y: garland(x) + 2 * s, sp: glow(mk, 7 * s, bulbCols[i % bulbCols.length], 1), f: 1.1 + 0.35 * (i % 3), ph: i * 1.7 };
  });
  const starS = Math.ceil(24 * s);
  const star = mk(starS, starS, (c) => {
    const m = starS / 2;
    const g = c.createRadialGradient(m, m, 0, m, m, m);
    g.addColorStop(0, 'rgba(255,240,170,.9)');
    g.addColorStop(0.35, 'rgba(255,220,120,.3)');
    g.addColorStop(1, 'rgba(255,220,120,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, starS, starS);
    c.fillStyle = '#fff3b0';
    starPath(c, m, m, 4, m * 0.5, m * 0.16);
    c.fill();
  });
  const sun = glow(mk, 60 * s, '255,244,200', 0.55);
  const sparkleSp = sparkle(mk, 6 * s, '255,250,225');
  const stars = dark ? makeStars(rnd, Math.max(8, Math.round(w / (40 * s))), w, y0 - 8 * s, 0.9, s, 1.6, 3.6) : [];
  const flake = glow(mk, 6 * s, '255,255,255', 1);
  const flakes = fallers(rnd, 32, [flake], u, { v: [0.045, 0.15], sc: [0.5, 1.1], amp: [6, 24], f: [0.4, 0.9], a: [0.5, 0.85] });
  return {
    draw(ctx, t) {
      let k = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (dark) k += drawStars(ctx, sparkleSp, stars, t, 0.7);
      else {
        blit(ctx, sun, w * 0.7, 22 * s, 150 * s, 0.6 + 0.08 * sin(t * 0.4));
        k++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      k++;
      const dim = dark ? 0.7 : 0.8;
      for (const b of bulbs) {
        blit(ctx, b.sp, b.x, b.y, 14 * s, (0.5 + 0.4 * sin(t * b.f + b.ph)) * dim);
        k++;
      }
      blit(ctx, star, fx, yb - (hts[tall] ?? H) - 1 * s, 16 * s, 0.7 + 0.25 * sin(t * 1.7));
      k++;
      k += drawFallers(ctx, flakes, t, w, h, u, { d: 8 * s, span: 1.1, margin: 0.05, k: 0.65 });
      rest(ctx);
      return k;
    },
  };
};

/* -------------------------- 2: a snowy village, windows glowing, smoke from the chimneys -------------------------- */

export const winter2: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const P = dark
    ? { far: '#27386f', farRoof: '#cfdcff', wall: ['#141c40', '#10173a', '#192350'], roof: '#0b1030', snow: '#e4edff', win: '#ffd67a', hill: '#33467f', ground: '#dfe8ff', door: '#0a0e28' }
    : { far: '#a9bbe6', farRoof: '#ffffff', wall: ['#c0768a', '#7aa3c9', '#d99a6c'], roof: '#8a4a52', snow: '#ffffff', win: '#ffe6a0', hill: '#dce8fb', ground: '#ffffff', door: '#6a3a3a' };
  const n = Math.max(3, Math.round(w / (88 * s)));
  const xs = across(rnd, n, w, 16 * s);
  const winPos: { x: number; y: number }[] = [];
  const smokes: { x: number; y: number }[] = [];
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.3, H * 0.05, P.hill, 0.4);
    // a few far houses on the hill, between the near ones
    for (let i = 0; i < n; i++) {
      const fx = (xs[i] ?? 0) + (w / n) * 0.5;
      if (fx > w - 10 * s) continue;
      const bw = 12 * s;
      const bh = 6.5 * s;
      c.fillStyle = P.far;
      c.fillRect(fx - bw / 2, y0 + H * 0.5 - bh, bw, bh);
      c.fillStyle = P.farRoof;
      c.beginPath();
      c.moveTo(fx - bw * 0.62, y0 + H * 0.5 - bh);
      c.lineTo(fx, y0 + H * 0.5 - bh - 5 * s);
      c.lineTo(fx + bw * 0.62, y0 + H * 0.5 - bh);
      c.closePath();
      c.fill();
    }
    band(c, w, h, yb - 3.5 * s, 1.6 * s, P.ground, 1.2, 1.4);
    xs.forEach((x, i) => {
      const bw = (17 + 5 * rnd()) * s;
      const bh = H * (0.34 + 0.08 * rnd());
      const ch = house(c, s, x, yb - 1 * s, bw, bh, P.wall[i % 3], P.roof, P.snow, P.win, P.door, 0.25 + 0.5 * rnd());
      smokes.push(ch);
      for (const f of [0.28, 0.72]) winPos.push({ x: x - bw / 2 + bw * f, y: yb - bh * 0.7 + 2 * s });
    });
    band(c, w, h, yb + 0.5 * s, 1.2 * s, P.snow, 0, 2);
    fadeFoot(c, w, h, lay.soft);
  });
  const lit = glow(mk, 8 * s, '255,200,100', 0.85);
  const smoke = glow(mk, 12 * s, dark ? '200,215,255' : '255,255,255', 0.9);
  const moon = crescent(mk, 11 * s, '#fff4d0');
  const moonGlow = glow(mk, 44 * s, '255,244,200', 0.45);
  const starSp = sparkle(mk, 6 * s, '255,250,225');
  const stars = dark ? makeStars(rnd, Math.max(10, Math.round(w / (34 * s))), w, y0 - 6 * s, 0.9, s, 1.6, 3.6) : [];
  const cloud = cloudSprite(mk, s, 'rgba(255,255,255,.34)', 1.1);
  const flake = glow(mk, 6 * s, '255,255,255', 1);
  const flakes = fallers(rnd, 28, [flake], u, { v: [0.04, 0.12], sc: [0.5, 1.1], amp: [6, 22], f: [0.4, 0.9], a: [0.5, 0.85] });
  return {
    draw(ctx, t) {
      let k = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      if (dark) {
        k += drawStars(ctx, starSp, stars, t, 0.7);
        blit(ctx, moonGlow, w * 0.7, 22 * s, 100 * s, 0.7);
        ctx.globalAlpha = 1;
        ctx.drawImage(moon, w * 0.7 - 12 * s, 22 * s - 12 * s, 24 * s, 24 * s);
        k += 2;
      } else {
        blitCloud(ctx, cloud, fmod(0.62 * w + t * 3 * s, w + 120 * s) - 40 * s, 25 * s, 62 * s, 0.9);
        k++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      k++;
      if (dark)
        winPos.forEach((p, i) => {
          blit(ctx, lit, p.x, p.y, 20 * s, 0.6 + 0.2 * sin(t * (1.3 + (i % 3) * 0.4) + i * 2));
          k++;
        });
      smokes.forEach((sm, i) => {
        for (let j = 0; j < 2; j++) {
          const p = (t * 0.1 + j / 2 + i * 0.23) % 1;
          blit(ctx, smoke, sm.x + sin(t * 0.7 + i + j) * 2 * s + p * 8 * s, sm.y - p * 18 * s, (5 + 13 * p) * s, 0.45 * (1 - p) * (dark ? 0.8 : 0.95));
          k++;
        }
      });
      k += drawFallers(ctx, flakes, t, w, h, u, { d: 8 * s, span: 1.1, margin: 0.05, k: 0.65 });
      rest(ctx);
      return k;
    },
  };
};

/* -------------------------- 3: aurora ribbons, falling frost crystals -------------------------- */

export const winter3: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const ribbons = (dark
    ? [['90,255,190', 0.5, 0.0], ['120,170,255', 0.62, 2.1], ['255,130,225', 0.7, 4.2]]
    : [['70,215,180', 0.55, 0.0], ['120,160,255', 0.66, 2.1], ['255,130,210', 0.7, 4.2]]) as [string, number, number][];
  const rw = Math.ceil(w * 1.4);
  const rh = Math.max(8, Math.ceil(y0 * 0.95));
  const curtains: Sprite[] = ribbons.map(([rgb, , ph]) =>
    mk(rw, rh, (c) => {
      for (let x = 0; x < rw; x += 2) {
        const f = x / rw;
        const top = rh * (0.1 + 0.1 * sin(f * 7 + ph) + 0.05 * sin(f * 17 + ph * 2));
        const hgt = rh * (0.38 + 0.2 * sin(f * 4.3 + ph * 1.3));
        const g = c.createLinearGradient(0, top, 0, top + hgt);
        g.addColorStop(0, `rgba(${rgb},0)`);
        g.addColorStop(0.55, `rgba(${rgb},${0.34 + 0.2 * sin(f * 11 + ph)})`);
        g.addColorStop(1, `rgba(${rgb},0)`);
        c.fillStyle = g;
        c.fillRect(x, top, 2.5, hgt);
      }
    }),
  );
  const nf = Math.max(3, Math.round(w / (100 * s)));
  const fxs = across(rnd, nf, w, 10 * s);
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.32, H * 0.07, dark ? '#1c4468' : '#cfe6f6', 0.9);
    fxs.forEach((x, i) => {
      const fh = H * (0.6 + 0.4 * ((i * 0.37 + rnd() * 0.5) % 1));
      c.fillStyle = dark ? '#06182a' : '#7fb0cc';
      for (let j = 0; j < 3; j++) {
        const yy = yb - fh + j * fh * 0.27;
        const hw = fh * (0.16 + 0.1 * j);
        c.beginPath();
        c.moveTo(x, yy);
        c.lineTo(x + hw, yy + fh * 0.4);
        c.lineTo(x - hw, yy + fh * 0.4);
        c.closePath();
        c.fill();
      }
      c.fillStyle = 'rgba(255,255,255,.85)';
      c.beginPath();
      c.moveTo(x, yb - fh);
      c.lineTo(x + fh * 0.1, yb - fh + fh * 0.2);
      c.lineTo(x - fh * 0.1, yb - fh + fh * 0.2);
      c.closePath();
      c.fill();
    });
    band(c, w, h, yb - 2.2 * s, 1.8 * s, dark ? '#dbe8fb' : '#ffffff', 1.1, 1.6);
    fadeFoot(c, w, h, lay.soft);
  });
  const starSp = sparkle(mk, 6 * s, dark ? '235,245,255' : '255,255,255');
  const stars = makeStars(rnd, dark ? 18 : 6, w, y0 - 6 * s, 0.95, s, 1.6, 3.6);
  const cs = Math.ceil(18 * s);
  const crys = fallers(rnd, 8, [crystal(mk, cs, dark ? '190,235,255' : '255,255,255'), crystal(mk, cs, dark ? '220,200,255' : '210,235,255')], u, { v: [0.03, 0.07], sc: [0.5, 1], amp: [8, 20], f: [0.3, 0.7], rs: 0.5, a: [0.45, 0.7] });
  const dot = glow(mk, 5 * s, '255,255,255', 1);
  const dots = fallers(rnd, 18, [dot], u, { v: [0.03, 0.09], sc: [0.5, 1.1], amp: [4, 14], f: [0.4, 0.9], a: [0.4, 0.8] });
  return {
    draw(ctx, t) {
      let k = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      k += drawStars(ctx, starSp, stars, t, dark ? 0.7 : 0.5);
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
      curtains.forEach((cur, i) => {
        const [, a, ph] = ribbons[i];
        ctx.globalAlpha = (dark ? a * 0.42 : a * 0.5) * (0.6 + 0.4 * sin(t * 0.32 + ph));
        ctx.drawImage(cur, -w * 0.2 + sin(t * 0.09 + ph) * 36 * s, sin(t * 0.13 + ph) * 4 * s);
        k++;
      });
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      k++;
      k += drawFallers(ctx, crys, t, w, h, u, { d: cs, span: 1.2, margin: 0.12, spin: true, flip: true });
      k += drawFallers(ctx, dots, t, w, h, u, { d: 6 * s, span: 1.1, margin: 0.05 });
      rest(ctx);
      return k;
    },
  };
};
