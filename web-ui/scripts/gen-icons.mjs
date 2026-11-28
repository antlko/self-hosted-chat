// Deterministic icon generator (no dependencies): rasterises the chat-bubble mark with 4x4 supersampling and writes PNGs with
// node:zlib. Usage: node scripts/gen-icons.mjs  (writes public/icons/*.png and public/icon-maskable.svg). Same input -> same bytes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const BLUE = [0x33, 0x90, 0xec];
const WHITE = [255, 255, 255];

// Bubble geometry in the 64x64 design grid of public/icon.svg: rounded rect x14..50, y14..42, r6 plus a tail triangle.
function inBubble(x, y) {
  if (x >= 14 && x <= 50 && y >= 14 && y <= 42) {
    const cx = x < 20 ? 20 : x > 44 ? 44 : x;
    const cy = y < 20 ? 20 : y > 36 ? 36 : y;
    return (x - cx) ** 2 + (y - cy) ** 2 <= 36;
  }
  // tail: (30,42) (20,51) (20,42)
  if (y > 42 && y <= 51 && x >= 20) {
    const edge = 20 + ((51 - y) / 9) * 10; // x of the slanted edge at this y
    return x >= 20 && x <= edge;
  }
  return false;
}

function inRoundRect(x, y, size, r) {
  if (x < 0 || y < 0 || x > size || y > size) return false;
  const cx = x < r ? r : x > size - r ? size - r : x;
  const cy = y < r ? r : y > size - r ? size - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

/** mode: any = rounded square + bubble; maskable = full-bleed square + bubble inside the 80% safe zone; touch = opaque square; mono = white bubble on transparent. */
function render(size, mode) {
  const px = Buffer.alloc(size * size * 4);
  const S = 4;
  const scale = mode === 'maskable' ? 0.78 : mode === 'mono' ? 1.45 : 1; // zoom of the bubble about the grid centre
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let bg = 0;
      let fg = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = i + (sx + 0.5) / S;
          const y = j + (sy + 0.5) / S;
          const u = (x / size) * 64;
          const v = (y / size) * 64;
          if (mode === 'any' ? inRoundRect(u, v, 64, 14) : mode !== 'mono') bg++;
          // bubble centred on the grid: its bounding box centre is (32, 32.5)
          const bu = (u - 32) / scale + 32;
          const bv = (v - 32.5) / scale + 32.5;
          if (inBubble(bu, bv)) fg++;
        }
      }
      const n = S * S;
      const o = (j * size + i) * 4;
      if (mode === 'mono') {
        px[o] = px[o + 1] = px[o + 2] = 255;
        px[o + 3] = Math.round((fg / n) * 255);
        continue;
      }
      const a = bg / n; // coverage of the background shape
      const f = Math.min(fg, bg) / n; // bubble over background
      const col = BLUE.map((c, k) => c * (a - f) / (a || 1) + WHITE[k] * f / (a || 1));
      px[o] = Math.round(col[0]);
      px[o + 1] = Math.round(col[1]);
      px[o + 2] = Math.round(col[2]);
      px[o + 3] = Math.round(a * 255);
    }
  }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(join(OUT, 'icons'), { recursive: true });
const files = [
  ['icon-192.png', 192, 'any'],
  ['icon-512.png', 512, 'any'],
  ['icon-maskable-512.png', 512, 'maskable'],
  ['apple-touch-icon.png', 180, 'touch'],
  ['badge-96.png', 96, 'mono'],
];
for (const [name, size, mode] of files) writeFileSync(join(OUT, 'icons', name), png(size, render(size, mode)));
writeFileSync(
  join(OUT, 'icon-maskable.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#3390ec"/><g transform="translate(32 32.5) scale(.78) translate(-32 -32.5)"><path d="M14 20a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v16a6 6 0 0 1-6 6H30l-10 9v-9h0a6 6 0 0 1-6-6z" fill="#fff"/></g></svg>\n',
);
console.log(`wrote ${files.length} PNGs + icon-maskable.svg to ${OUT}`);
