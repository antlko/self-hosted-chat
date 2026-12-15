/** Autumn (ADR-016), three variations, each with a light-theme day look and a dark-theme dusk / night look. The sky is CSS (profilebg.css). */
import { TAU, blit, blitBase, blitWH, disc, drawFallers, drawStars, fallers, fmod, glow, hill, makeStars, mkLeaf, rest, sin, sparkle, unit, vfill, type Build, type Sprite } from './kit';

/** Leaf sprites: 3 shapes x the given colours (oval, birch heart, five-lobed maple). */
function leafSprites(mk: Parameters<Build>[4], d: number, colors: string[]): Sprite[] {
  return [0, 1, 2].flatMap((k) => colors.map((col) => mk(d, d, (c) => mkLeaf(c, d, k, col))));
}

/* -------------------------- 1: leaves, a round tree and a pumpkin -------------------------- */

export const autumn1: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const back = mk(w, h, (c) => {
    hill(c, w, h, 0.8, 0.06, dark ? '#6b2f2c' : '#c05a2c', false);
    hill(c, w, h, 0.9, 0.05, dark ? '#3b1a24' : '#8c3524', true);
    const tx = w * 0.84;
    const by = h * 0.93;
    const th = h * 0.26;
    c.fillStyle = dark ? '#2a1420' : '#5b2d1d';
    c.beginPath();
    c.moveTo(tx - 4.5 * u, by);
    c.quadraticCurveTo(tx - 2 * u, by - th * 0.5, tx - 3 * u, by - th);
    c.lineTo(tx + 3 * u, by - th);
    c.quadraticCurveTo(tx + 2 * u, by - th * 0.5, tx + 4.5 * u, by);
    c.closePath();
    c.fill();
    const R = Math.min(h * 0.14, 34 * u);
    const cy = by - th - R * 0.55;
    const cols = dark ? ['#9a3a22', '#c0602a', '#d98a35', '#b04a22'] : ['#d4561f', '#ec8a2e', '#f5ad3b', '#e0702b'];
    const blobs: [number, number, number, number][] = [[-0.95, 0.25, 0.8, 0], [0.95, 0.3, 0.78, 0], [0, -0.1, 1, 1], [-0.55, -0.45, 0.7, 2], [0.5, -0.5, 0.66, 2], [0, 0.45, 0.75, 3]];
    for (const [dx, dy, k, ci] of blobs) disc(c, tx + dx * R, cy + dy * R, R * k, cols[ci]);
    // a pumpkin on the near hill
    const px = w * 0.17;
    const py = h * 0.935;
    const rx = 10 * u;
    const ry = 8 * u;
    c.fillStyle = dark ? '#e0701c' : '#ff8c2a';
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
    if (dark) {
      // a jack-o'-lantern: the face glows
      c.fillStyle = '#ffe08a';
      for (const sx of [-0.42, 0.42]) {
        c.beginPath();
        c.moveTo(px + sx * rx, py - ry * 0.45);
        c.lineTo(px + sx * rx - 2.2 * u, py - ry * 0.05);
        c.lineTo(px + sx * rx + 2.2 * u, py - ry * 0.05);
        c.closePath();
        c.fill();
      }
      c.beginPath();
      c.arc(px, py + ry * 0.12, rx * 0.5, 0.15 * Math.PI, 0.85 * Math.PI);
      c.fill();
    }
  });
  const sun = dark ? glow(mk, 70 * u, '255,200,140', 0.9) : glow(mk, 70 * u, '255,236,170', 0.95);
  const lantern = glow(mk, 26 * u, '255,190,80', 1);
  const d = Math.ceil(24 * u);
  const leaves = fallers(rnd, 14, leafSprites(mk, d, ['#f4b73a', '#e2702b', '#b9402a']), u, { v: [0.07, 0.12], sc: [0.75, 1.3], amp: [14, 36], f: [0.5, 1], rs: 0.9 });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sun, w * 0.2, h * 0.16, 150 * u, (0.55 + 0.1 * sin(t * 0.5)) * (dark ? 0.8 : 1));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      if (dark) {
        blit(ctx, lantern, w * 0.17, h * 0.935, 70 * u, 0.55 + 0.25 * sin(t * 2.1) * sin(t * 0.7));
        n++;
      }
      // a gust every 16 s: a short warm push to the side with a little extra spin
      const g = (fmod(t, 16) - 11) / 1.6;
      n += drawFallers(ctx, leaves, t, w, h, u, { d, span: 1.3, margin: 0.15, spin: true, gust: Math.exp(-g * g) });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a foggy forest with sun (moon) rays -------------------------- */

export const autumn2: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const fog = dark ? '110,160,165' : '255,240,205';
  const layers = dark
    ? [{ n: 7, c: '#2c504f', wd: 3 }, { n: 6, c: '#1a3a3b', wd: 5 }, { n: 5, c: '#0b1f22', wd: 8 }]
    : [{ n: 7, c: '#c9a864', wd: 3 }, { n: 6, c: '#9c7a3e', wd: 5 }, { n: 5, c: '#5e4524', wd: 8 }];
  const foliage = dark ? ['#4a6a4a', '#6a6a3a', '#3a5a52'] : ['#f2a73a', '#e3782b', '#c8521f'];
  const back = mk(w, h, (c) => {
    layers.forEach((L, li) => {
      for (let i = 0; i < L.n; i++) {
        const x = ((i + 0.3 + 0.5 * rnd()) / L.n) * w;
        const tw = (L.wd * (0.7 + 0.6 * rnd())) * u;
        c.fillStyle = L.c;
        c.beginPath();
        c.moveTo(x - tw * 0.6, h);
        c.quadraticCurveTo(x - tw * 0.3, h * 0.5, x - tw * 0.4, 0);
        c.lineTo(x + tw * 0.4, 0);
        c.quadraticCurveTo(x + tw * 0.3, h * 0.5, x + tw * 0.6, h);
        c.closePath();
        c.fill();
        // clumps of foliage hanging near the top (nearer trees: bigger)
        for (let k = 0; k < 3; k++) disc(c, x + (rnd() - 0.5) * 22 * u * (li + 1), h * (0.04 + 0.2 * rnd()), (5 + 6 * rnd()) * u * (0.6 + li * 0.35), foliage[Math.floor(rnd() * 3)] + (li === 2 ? '' : 'cc'));
      }
      // fog between the layers: thickest at the ground
      if (li < 2) vfill(c, 0, 0, w, h, [[0, `rgba(${fog},0)`], [0.55, `rgba(${fog},${dark ? 0.12 : 0.16})`], [1, `rgba(${fog},${dark ? 0.5 : 0.6})`]]);
    });
    hill(c, w, h, 0.92, 0.03, dark ? '#0a1a1c' : '#4a3520', false);
  });
  const ray = mk(Math.ceil(26 * u), Math.ceil(h * 1.6), (c) => {
    const rw = Math.ceil(26 * u);
    const g = c.createLinearGradient(0, 0, rw, 0);
    const rc = dark ? '200,225,255' : '255,244,190';
    g.addColorStop(0, `rgba(${rc},0)`);
    g.addColorStop(0.5, `rgba(${rc},1)`);
    g.addColorStop(1, `rgba(${rc},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, rw, h * 1.6);
    c.globalCompositeOperation = 'destination-in';
    vfill(c, 0, 0, rw, h * 1.6, [[0, 'rgba(0,0,0,1)'], [0.7, 'rgba(0,0,0,.4)'], [1, 'rgba(0,0,0,0)']]);
  });
  const rays = [0.18, 0.4, 0.62, 0.84].map((x, i) => ({ x: x * w, wd: (30 + 22 * rnd()) * u, f: 0.35 + 0.15 * i, ph: rnd() * TAU }));
  const bank = glow(mk, 90 * u, fog, dark ? 0.35 : 0.55);
  const banks = [0, 1, 2].map((i) => ({ x: w * (0.2 + 0.3 * i), y: h * (0.62 + 0.1 * i), f: 0.07 + 0.03 * i, ph: rnd() * TAU, d: (260 + 60 * i) * u }));
  const mote = glow(mk, 6 * u, dark ? '190,230,255' : '255,236,170', 1);
  const motes = fallers(rnd, 14, [mote], u, { v: [0.012, 0.03], sc: [0.7, 1.4], amp: [10, 26], f: [0.3, 0.8], a: [0.5, 1] });
  const leaves = fallers(rnd, 7, leafSprites(mk, Math.ceil(20 * u), dark ? ['#7a8a4a'] : ['#f4b73a', '#c8521f']), u, { v: [0.06, 0.1], sc: [0.7, 1.1], amp: [12, 28], rs: 0.8 });
  const d = Math.ceil(20 * u);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      for (const r of rays) {
        blitWH(ctx, ray, r.x, h * 0.45, r.wd, h * 1.6, 0.32, (dark ? 0.3 : 0.62) * (0.55 + 0.45 * sin(t * r.f + r.ph)));
        n++;
      }
      for (const b of banks) {
        blit(ctx, bank, b.x + sin(t * b.f + b.ph) * 60 * u, b.y, b.d, 0.5 + 0.2 * sin(t * b.f * 2 + b.ph));
        n++;
      }
      n += drawFallers(ctx, motes, t, w, h, u, { d: 12 * u, span: 1, margin: 0, dir: -1, k: 0.4 + 0.6 * Math.abs(sin(t * 0.8)) });
      n += drawFallers(ctx, leaves, t, w, h, u, { d, span: 1.3, margin: 0.15, spin: true });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: a golden field of wheat, hay bales, birds -------------------------- */

export const autumn3: Build = (w, h, dark, rnd, mk) => {
  const u = unit(w, h);
  const sx = w * 0.7;
  const sy = h * 0.58;
  const stars = dark ? makeStars(rnd, 14, w, h, 0.45, u, 2, 4.5) : [];
  const star = sparkle(mk, 8 * u, '255,244,214');
  const back = mk(w, h, (c) => {
    if (dark) {
      disc(c, sx, sy, 22 * u, '#ffcf8a');
      disc(c, sx - 6 * u, sy - 3 * u, 18 * u, 'rgba(255,170,90,.35)');
    } else disc(c, sx, sy, 24 * u, '#fff3c8');
    hill(c, w, h, 0.72, 0.05, dark ? '#4a2a3a' : '#e8a24a', false);
    hill(c, w, h, 0.8, 0.045, dark ? '#38202e' : '#d78a2e', true);
    // round hay bales on the middle hill
    for (const [bx, by, br] of [[0.2, 0.8, 8], [0.31, 0.82, 6.5], [0.58, 0.79, 7]] as const) {
      disc(c, w * bx, h * by, br * u, dark ? '#a8742e' : '#f1c25a');
      c.strokeStyle = dark ? 'rgba(60,30,10,.6)' : 'rgba(140,80,10,.55)';
      c.lineWidth = Math.max(1, u);
      c.beginPath();
      c.arc(w * bx, h * by, br * u * 0.62, 0, TAU * 0.78);
      c.arc(w * bx, h * by, br * u * 0.3, 0, TAU * 0.78);
      c.stroke();
    }
    hill(c, w, h, 0.9, 0.035, dark ? '#2a1824' : '#b8741f', false);
  });
  const sunGlow = glow(mk, 130 * u, dark ? '255,170,100' : '255,225,140', 0.95);
  const sw = Math.ceil(10 * u);
  const sh = Math.ceil(46 * u);
  const wheat = (col: string, ear: string): Sprite =>
    mk(sw, sh, (c) => {
      c.strokeStyle = col;
      c.lineWidth = Math.max(1, sw * 0.14);
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(sw / 2, sh);
      c.quadraticCurveTo(sw / 2 + sw * 0.12, sh * 0.55, sw / 2, sh * 0.2);
      c.stroke();
      c.fillStyle = ear;
      for (let i = 0; i < 5; i++) {
        c.beginPath();
        c.ellipse(sw / 2 + (i % 2 ? 1 : -1) * sw * 0.18, sh * (0.07 + 0.075 * i) + sw * 0.18, sw * 0.17, sw * 0.32, (i % 2 ? 1 : -1) * 0.5, 0, TAU);
        c.fill();
      }
    });
  const ws = dark ? [wheat('#7a5a2a', '#c9993a'), wheat('#6a4a24', '#b08530')] : [wheat('#c8902a', '#f6cd55'), wheat('#b27a22', '#eeb93f')];
  const stalks = Array.from({ length: 30 }, (_, i) => ({ sp: ws[i % 2], x: ((i + 0.5 + 0.4 * (rnd() - 0.5)) / 30) * w, y: h * (0.9 + 0.1 * rnd()), s: 0.8 + 0.5 * rnd(), f: 0.7 + 0.5 * rnd(), ph: rnd() * TAU }));
  stalks.sort((a, b) => a.y - b.y);
  const wing = mk(Math.ceil(10 * u), Math.ceil(5 * u), (c) => {
    c.strokeStyle = dark ? '#2a1a28' : '#5a3a22';
    c.lineWidth = Math.max(1.2, 1.4 * u);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(0, 5 * u);
    c.quadraticCurveTo(2.5 * u, 0, 5 * u, 3.4 * u);
    c.quadraticCurveTo(7.5 * u, 0, 10 * u, 5 * u);
    c.stroke();
  });
  const birds = [0, 1, 2].map((i) => ({ y: h * (0.2 + 0.1 * i), v: 0.018 + 0.006 * i, ph: rnd() * TAU, x0: rnd(), s: 1 - i * 0.18 }));
  const bw = Math.ceil(10 * u);
  const bh = Math.ceil(5 * u);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sunGlow, sx, sy, 330 * u, (0.85 + 0.1 * sin(t * 0.5)) * (dark ? 0.8 : 1));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      n += drawStars(ctx, star, stars, t);
      for (const b of birds) {
        const x = fmod(b.x0 * w + b.v * w * t, w + 40 * u) - 20 * u;
        blitWH(ctx, wing, x, b.y + sin(t * 0.9 + b.ph) * 5 * u, bw * 1.6 * b.s, bh * 1.6 * b.s * (0.35 + 0.65 * Math.abs(sin(t * 4 + b.ph))), 0, 0.9);
        n++;
      }
      // the wheat sways in waves that roll across the field
      const gust = 0.5 + 0.5 * sin(t * 0.35);
      for (const s of stalks) {
        blitBase(ctx, s.sp, s.x, s.y, sw * s.s * 1.3, sh * s.s * 1.3, sin(t * s.f + s.ph + (s.x / w) * 5) * (0.07 + 0.08 * gust), 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
