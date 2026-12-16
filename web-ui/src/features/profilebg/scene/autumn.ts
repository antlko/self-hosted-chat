/**
 * Autumn (ADR-016), three variations, each with a light-theme day look and a dark-theme dusk / night look. The sky is CSS (profilebg.css). Layout contract (kit.ts `Lay`):
 * the sky holds only dim, soft, slow things; every silhouette (trees, hay, wheat, pumpkins, hills) stands in the ground strip at the bottom.
 */
import {
  TAU, across, band, blit, blitBase, blitWH, disc, drawFallers, drawStars, fadeFoot, fallers, fmod, glow, ground, makeStars, mkLeaf, rest, sin, sparkle, vfill, type Build, type Sprite,
} from './kit';

/** Leaf sprites: 3 shapes x the given colours (oval, birch heart, five-lobed maple). */
function leafSprites(mk: Parameters<Build>[4], d: number, colors: string[]): Sprite[] {
  return [0, 1, 2].flatMap((k) => colors.map((col) => mk(d, d, (c) => mkLeaf(c, d, k, col))));
}

/** A round-crowned tree standing on (x, base): `H` tall in all. */
function roundTree(c: CanvasRenderingContext2D, s: number, x: number, base: number, H: number, trunk: string, cols: string[]): void {
  const th = H * 0.42;
  const R = H * 0.3;
  c.fillStyle = trunk;
  c.beginPath();
  c.moveTo(x - 2.4 * s, base);
  c.quadraticCurveTo(x - 1.1 * s, base - th * 0.5, x - 1.6 * s, base - th);
  c.lineTo(x + 1.6 * s, base - th);
  c.quadraticCurveTo(x + 1.1 * s, base - th * 0.5, x + 2.4 * s, base);
  c.closePath();
  c.fill();
  const cy = base - th - R * 0.55;
  const blobs: [number, number, number, number][] = [[-0.95, 0.25, 0.8, 0], [0.95, 0.3, 0.78, 0], [0, -0.1, 1, 1], [-0.55, -0.45, 0.7, 2], [0.5, -0.5, 0.66, 2], [0, 0.45, 0.75, 3]];
  for (const [dx, dy, k, ci] of blobs) disc(c, x + dx * R, cy + dy * R, R * k, cols[ci]);
}

/* -------------------------- 1: leaves, round trees and a pumpkin -------------------------- */

export const autumn1: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const cols = dark ? ['#9a3a22', '#c0602a', '#d98a35', '#b04a22'] : ['#d4561f', '#ec8a2e', '#f5ad3b', '#e0702b'];
  const trunk = dark ? '#2a1420' : '#5b2d1d';
  const tx = w * 0.84;
  const px = w * 0.16;
  const ry = Math.min(8 * s, H * 0.24);
  const rx = ry * 1.25;
  const py = yb - ry * 0.3;
  const back = mk(w, h, (c) => {
    band(c, w, h, y0 + H * 0.35, H * 0.07, dark ? '#6b2f2c' : '#c05a2c', 0.5);
    roundTree(c, s, w * 0.52, yb - 2 * s, H * 0.66, trunk, cols);
    band(c, w, h, yb - 2.5 * s, 1.8 * s, dark ? '#3b1a24' : '#8c3524', 2, 1.3);
    roundTree(c, s, tx, yb - 1 * s, H, trunk, cols);
    // a pumpkin in front
    c.fillStyle = dark ? '#e0701c' : '#ff8c2a';
    c.beginPath();
    c.ellipse(px, py, rx, ry, 0, 0, TAU);
    c.fill();
    c.strokeStyle = 'rgba(150,60,10,.55)';
    c.lineWidth = Math.max(1, 0.9 * s);
    for (const k of [0.62, 0.28]) {
      c.beginPath();
      c.ellipse(px, py, rx * k, ry, 0, 0, TAU);
      c.stroke();
    }
    c.fillStyle = '#5a7a2a';
    c.fillRect(px - 1.1 * s, py - ry - 3 * s, 2.2 * s, 3.6 * s);
    if (dark) {
      // a jack-o'-lantern: the face glows
      c.fillStyle = '#ffe08a';
      for (const sx of [-0.42, 0.42]) {
        c.beginPath();
        c.moveTo(px + sx * rx, py - ry * 0.45);
        c.lineTo(px + sx * rx - 1.9 * s, py - ry * 0.05);
        c.lineTo(px + sx * rx + 1.9 * s, py - ry * 0.05);
        c.closePath();
        c.fill();
      }
      c.beginPath();
      c.arc(px, py + ry * 0.12, rx * 0.5, 0.15 * Math.PI, 0.85 * Math.PI);
      c.fill();
    }
    band(c, w, h, yb + 1 * s, 1.2 * s, dark ? '#3b1a24' : '#8c3524', 0.4, 2);
    fadeFoot(c, w, h, lay.soft);
  });
  const sun = dark ? glow(mk, 60 * s, '255,200,140', 0.6) : glow(mk, 60 * s, '255,236,170', 0.6);
  const lantern = glow(mk, 20 * s, '255,190,80', 1);
  const d = Math.ceil(17 * s);
  const leaves = fallers(rnd, 12, leafSprites(mk, d, ['#f4b73a', '#e2702b', '#b9402a']), u, { v: [0.07, 0.12], sc: [0.7, 1.2], amp: [14, 36], f: [0.5, 1], rs: 0.9 });
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      blit(ctx, sun, w * 0.7, 22 * s, 140 * s, (0.6 + 0.08 * sin(t * 0.5)) * (dark ? 0.8 : 1));
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      if (dark) {
        blit(ctx, lantern, px, py, 46 * s, 0.5 + 0.22 * sin(t * 2.1) * sin(t * 0.7));
        n++;
      }
      // a gust every 16 s: a short warm push to the side with a little extra spin
      const g = (fmod(t, 16) - 11) / 1.6;
      n += drawFallers(ctx, leaves, t, w, h, u, { d, span: 1.3, margin: 0.15, spin: true, gust: Math.exp(-g * g), k: 0.6 });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 2: a foggy forest with sun (moon) rays -------------------------- */

export const autumn2: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const u = s;
  const fog = dark ? '110,160,165' : '255,240,205';
  const layers = dark
    ? [{ n: 8, c: '#2c504f', k: 0.55 }, { n: 6, c: '#1a3a3b', k: 0.78 }, { n: 5, c: '#0b1f22', k: 1 }]
    : [{ n: 8, c: '#c9a864', k: 0.55 }, { n: 6, c: '#9c7a3e', k: 0.78 }, { n: 5, c: '#5e4524', k: 1 }];
  const foliage = dark ? ['#4a6a4a', '#6a6a3a', '#3a5a52'] : ['#f2a73a', '#e3782b', '#c8521f'];
  const per = Math.max(1, w / (360 * s)); // wider boxes get more trees
  const back = mk(w, h, (c) => {
    layers.forEach((L, li) => {
      const xs = across(rnd, Math.round(L.n * per), w, 8 * s);
      for (const x of xs) {
        const th = H * L.k * (0.8 + 0.2 * rnd());
        const tw = (2 + 2 * li) * s;
        c.fillStyle = L.c;
        c.beginPath();
        c.moveTo(x - tw * 0.8, yb + 2 * s);
        c.quadraticCurveTo(x - tw * 0.4, yb - th * 0.5, x - tw * 0.4, yb - th * 0.7);
        c.lineTo(x + tw * 0.4, yb - th * 0.7);
        c.quadraticCurveTo(x + tw * 0.4, yb - th * 0.5, x + tw * 0.8, yb + 2 * s);
        c.closePath();
        c.fill();
        // the crown: clumps of foliage on top of the trunk (nearer trees: bigger)
        for (let k = 0; k < 3; k++) disc(c, x + (rnd() - 0.5) * 8 * s * (li + 1), yb - th * (0.72 + 0.14 * rnd()), (3.2 + 3.4 * rnd()) * s * (0.7 + li * 0.35) * (th / H + 0.3), foliage[Math.floor(rnd() * 3)] + (li === 2 ? '' : 'cc'));
      }
      // fog between the layers: thickest at the ground
      if (li < 2) vfill(c, 0, y0, w, h, [[0, `rgba(${fog},0)`], [0.55, `rgba(${fog},${dark ? 0.14 : 0.2})`], [1, `rgba(${fog},${dark ? 0.5 : 0.6})`]]);
    });
    band(c, w, h, yb - 1.5 * s, 1.5 * s, dark ? '#0a1a1c' : '#4a3520', 0.5, 1.5);
    fadeFoot(c, w, h, lay.soft);
  });
  const rh = Math.ceil(h * 1.1);
  const rwid = Math.ceil(24 * s);
  const ray = mk(rwid, rh, (c) => {
    const g = c.createLinearGradient(0, 0, rwid, 0);
    const rc = dark ? '200,225,255' : '255,244,190';
    g.addColorStop(0, `rgba(${rc},0)`);
    g.addColorStop(0.5, `rgba(${rc},1)`);
    g.addColorStop(1, `rgba(${rc},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, rwid, rh);
    c.globalCompositeOperation = 'destination-in';
    vfill(c, 0, 0, rwid, rh, [[0, 'rgba(0,0,0,.5)'], [0.6, 'rgba(0,0,0,.5)'], [1, 'rgba(0,0,0,0)']]);
  });
  const rays = [0.3, 0.52, 0.74, 0.92].map((x, i) => ({ x: x * w, wd: (26 + 18 * rnd()) * s, f: 0.35 + 0.15 * i, ph: rnd() * TAU }));
  const bank = glow(mk, 60 * s, fog, dark ? 0.35 : 0.5);
  const banks = [0, 1, 2].map((i) => ({ x: w * (0.2 + 0.3 * i), y: y0 + H * (0.45 + 0.1 * i), f: 0.07 + 0.03 * i, ph: rnd() * TAU, d: (170 + 40 * i) * s }));
  const mote = glow(mk, 5 * s, dark ? '190,230,255' : '255,236,170', 1);
  const motes = fallers(rnd, 12, [mote], u, { v: [0.012, 0.03], sc: [0.7, 1.3], amp: [10, 26], f: [0.3, 0.8], a: [0.4, 0.8] });
  const leaves = fallers(rnd, 6, leafSprites(mk, Math.ceil(15 * s), dark ? ['#7a8a4a'] : ['#f4b73a', '#c8521f']), u, { v: [0.06, 0.1], sc: [0.7, 1.1], amp: [12, 28], rs: 0.8 });
  const d = Math.ceil(15 * s);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      for (const r of rays) {
        blitWH(ctx, ray, r.x, rh * 0.45, r.wd, rh, 0.32, (dark ? 0.2 : 0.34) * (0.55 + 0.45 * sin(t * r.f + r.ph)));
        n++;
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n++;
      for (const b of banks) {
        blit(ctx, bank, b.x + sin(t * b.f + b.ph) * 40 * s, b.y, b.d, 0.5 + 0.2 * sin(t * b.f * 2 + b.ph));
        n++;
      }
      n += drawFallers(ctx, motes, t, w, h, u, { d: 9 * s, span: 1, margin: 0, dir: -1, k: 0.35 + 0.5 * Math.abs(sin(t * 0.8)) });
      n += drawFallers(ctx, leaves, t, w, h, u, { d, span: 1.3, margin: 0.15, spin: true, k: 0.6 });
      rest(ctx);
      return n;
    },
  };
};

/* -------------------------- 3: a golden field of wheat, hay bales, birds -------------------------- */

export const autumn3: Build = (w, h, dark, rnd, mk, _seed, lay) => {
  const { s, y0, yb, H } = ground(h, lay);
  const sx = w * 0.7;
  const sy = y0 + H * 0.5; // the sun (the harvest moon at dusk) sits on the horizon, half behind the far hill, below the strip's top edge
  const stars = dark ? makeStars(rnd, Math.max(10, Math.round(w / (40 * s))), w, y0 - 6 * s, 0.95, s, 1.6, 3.4) : [];
  const star = sparkle(mk, 6 * s, '255,244,214');
  const bales = across(rnd, Math.max(2, Math.round(w / (150 * s))), w, 14 * s).map((x) => ({ x, r: (6 + 2 * rnd()) * s }));
  const back = mk(w, h, (c) => {
    if (dark) {
      disc(c, sx, sy, 9.5 * s, '#ffcf8a');
      disc(c, sx - 2.5 * s, sy - 1.2 * s, 7.5 * s, 'rgba(255,170,90,.35)');
    } else disc(c, sx, sy, 9.5 * s, '#fff3c8');
    band(c, w, h, y0 + H * 0.4, H * 0.05, dark ? '#4a2a3a' : '#e8a24a', 0.2);
    band(c, w, h, y0 + H * 0.6, H * 0.04, dark ? '#38202e' : '#d78a2e', 2.2);
    // round hay bales on the middle hill
    for (const b of bales) {
      const by = y0 + H * 0.6 + 2.2 * s;
      disc(c, b.x, by, b.r, dark ? '#a8742e' : '#f1c25a');
      c.strokeStyle = dark ? 'rgba(60,30,10,.6)' : 'rgba(140,80,10,.55)';
      c.lineWidth = Math.max(1, 0.9 * s);
      c.beginPath();
      c.arc(b.x, by, b.r * 0.62, 0, TAU * 0.78);
      c.arc(b.x, by, b.r * 0.3, 0, TAU * 0.78);
      c.stroke();
    }
    band(c, w, h, yb - 2 * s, 1.5 * s, dark ? '#2a1824' : '#b8741f', 1, 1.4);
    fadeFoot(c, w, h, lay.soft);
  });
  const sunGlow = glow(mk, 70 * s, dark ? '255,170,100' : '255,225,140', 0.6);
  const sw = Math.ceil(7 * s);
  const sh = Math.max(8, Math.ceil(H * 0.62));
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
  const ns = Math.min(40, Math.max(14, Math.round(w / (11 * s))));
  const stalks = Array.from({ length: ns }, (_, i) => ({ sp: ws[i % 2], x: ((i + 0.5 + 0.4 * (rnd() - 0.5)) / ns) * w, y: yb + 2 * s + 1.5 * s * rnd(), s: 0.8 + 0.3 * rnd(), f: 0.7 + 0.5 * rnd(), ph: rnd() * TAU }));
  stalks.sort((a, b) => a.y - b.y);
  const wing = mk(Math.ceil(10 * s), Math.ceil(5 * s), (c) => {
    c.strokeStyle = dark ? '#2a1a28' : '#5a3a22';
    c.lineWidth = Math.max(1.2, 1.2 * s);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(0, 5 * s);
    c.quadraticCurveTo(2.5 * s, 0, 5 * s, 3.4 * s);
    c.quadraticCurveTo(7.5 * s, 0, 10 * s, 5 * s);
    c.stroke();
  });
  const birds = [0, 1].map((i) => ({ y: y0 + H * (0.05 + 0.18 * i), v: 0.018 + 0.006 * i, ph: rnd() * TAU, x0: rnd(), s: 1 - i * 0.2 }));
  const bw = Math.ceil(10 * s);
  const bh = Math.ceil(5 * s);
  return {
    draw(ctx, t) {
      let n = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      n += drawStars(ctx, star, stars, t, 0.7);
      blitWH(ctx, sunGlow, sx, sy, 130 * s, 60 * s, 0, (0.8 + 0.1 * sin(t * 0.5)) * (dark ? 0.8 : 1)); // a flat glow on the horizon
      ctx.globalAlpha = 1;
      ctx.drawImage(back, 0, 0);
      n += 2;
      for (const b of birds) {
        const x = fmod(b.x0 * w + b.v * w * t, w + 40 * s) - 20 * s;
        blitWH(ctx, wing, x, b.y + sin(t * 0.9 + b.ph) * 3 * s, bw * 1.3 * b.s, bh * 1.3 * b.s * (0.35 + 0.65 * Math.abs(sin(t * 4 + b.ph))), 0, 0.85);
        n++;
      }
      // the wheat sways in waves that roll across the field
      const gust = 0.5 + 0.5 * sin(t * 0.35);
      for (const st of stalks) {
        blitBase(ctx, st.sp, st.x, st.y, sw * st.s * 1.3, sh * st.s * 1.3, sin(t * st.f + st.ph + (st.x / w) * 5) * (0.07 + 0.08 * gust), 1);
        n++;
      }
      rest(ctx);
      return n;
    },
  };
};
