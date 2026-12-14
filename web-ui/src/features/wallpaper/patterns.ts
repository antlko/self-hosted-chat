/**
 * Doodle pattern tiles of the built-in chat backgrounds (ADR-014 section 4). ORIGINAL line art, drawn here as compact SVG path data on a 24 grid
 * (no binary assets, nothing copied from another app). A tile is 240x240: 12-20 glyphs placed from a seeded layout, so a tile is the same
 * string every time. The SVG is used twice by wallpaper.css: as a plain background (light theme, ~12% dark) and as a `mask-image` (dark theme).
 */

export type PatternId = 'chat' | 'space' | 'nature' | 'weather' | 'geometry' | 'love';
export const PATTERN_IDS: readonly PatternId[] = ['chat', 'space', 'nature', 'weather', 'geometry', 'love'];
export const TILE = 240;

/** Glyphs: stroke-only paths on a 24x24 grid, centred on (12,12). `h.01` is a dot (round cap). */
const GLYPHS: Record<string, string> = {
  bubble: 'M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-5 4v-4H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  chat: 'M12 4C7 4 3 7.5 3 12c0 2 .8 3.7 2 5l-1 3.5 4-1.7c1.2.4 2.5.7 4 .7 5 0 9-3.5 9-8s-4-8-9-8zM8 12h.01M12 12h.01M16 12h.01',
  plane: 'M3 11 21 3l-6 18-3.5-7.5zM11.5 13.5 21 3',
  heart: 'M12 20S3 14.5 3 8.5a4.5 4.5 0 0 1 9-2 4.5 4.5 0 0 1 9 2C21 14.5 12 20 12 20z',
  smile: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 14q4 4 8 0M9 9.5h.01M15 9.5h.01',
  mail: 'M3 6h18v12H3zM3 7l9 7 9-7',
  bell: 'M6 17v-6a6 6 0 0 1 12 0v6l2 2H4zM10 21h4',
  thumb: 'M7 11v9H4v-9zM7 11l4-8c2 0 3 1 3 3l-.5 4H19a2 2 0 0 1 2 2l-1.5 6a2 2 0 0 1-2 1.5H7',
  planet: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10zM3 14.5C1.5 12 6 8.5 12 7.5s9.5 0 9 2.5',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  rocket: 'M12 2c3 2.5 4.5 6 4.5 10l-2 3h-5l-2-3C7.5 8 9 4.5 12 2zM9.5 15l-3 3 1 3 3-2M14.5 15l3 3-1 3-3-2M12 8.5h.01',
  moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z',
  spark: 'M12 3c.8 5 2.5 7.2 8 9-5.5 1.8-7.2 4-8 9-.8-5-2.5-7.2-8-9 5.5-1.8 7.2-4 8-9z',
  ufo: 'M3 14c0-2 4-3 9-3s9 1 9 3-4 3-9 3-9-1-9-3zM7 11.5C7 8 9 6 12 6s5 2 5 5.5M7 18l-1.5 2M17 18l1.5 2',
  comet: 'M18.5 5.5a3 3 0 1 1-4.2 4.2 3 3 0 0 1 4.2-4.2zM14 10 3 21M12 8 3 14M16 12l-6 9',
  leaf: 'M4 20C4 10 10 4 20 4c0 10-6 16-16 16zM4 20 14 10',
  flower: 'M12 3a3 3 0 0 1 0 6 3 3 0 0 1 0-6zM12 15a3 3 0 0 1 0 6 3 3 0 0 1 0-6zM3 12a3 3 0 0 1 6 0 3 3 0 0 1-6 0zM15 12a3 3 0 0 1 6 0 3 3 0 0 1-6 0z',
  pine: 'M12 2 6 10h3l-4 6h14l-4-6h3zM12 16v5',
  mushroom: 'M3 12a9 8 0 0 1 18 0zM9 12v6a3 3 0 0 0 6 0v-6M9 8.5h.01M14.5 7.5h.01',
  paw: 'M12 12c-3 0-5 3-5 5.5C7 20 9 20 12 19c3 1 5 1 5-1.5 0-2.5-2-5.5-5-5.5zM5 9.5h.01M9 6h.01M15 6h.01M19 9.5h.01',
  mountain: 'M2 19 9 7l4 7 3-4 6 9z',
  sprout: 'M12 21v-9M12 12c0-4-3-6-7-6 0 4 3 6 7 6zM12 14c0-3 2-5 6-5 0 3-2 5-6 5z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8',
  cloud: 'M7 18h10.5a4 4 0 0 0 .5-8 6 6 0 0 0-11.5-1A4.5 4.5 0 0 0 7 18z',
  rain: 'M7 14h10.5a3.5 3.5 0 0 0 .5-7 5.5 5.5 0 0 0-10.5-1A4 4 0 0 0 7 14zM8 17l-1 3M12 17l-1 3M16 17l-1 3',
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  flake: 'M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 2 3-2M9 20l3-2 3 2',
  umbrella: 'M3 12a9 8 0 0 1 18 0zM12 12v6a2 2 0 0 0 4 0M12 4V3',
  drop: 'M12 3C8 8 6 11 6 14a6 6 0 0 0 12 0c0-3-2-6-6-11z',
  rainbow: 'M3 18a9 9 0 0 1 18 0M7 18a5 5 0 0 1 10 0',
  wind: 'M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h6',
  tri: 'M12 4 21 20H3z',
  square: 'M5 5h14v14H5z',
  circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
  diamond: 'M12 3l9 9-9 9-9-9z',
  hex: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z',
  plus: 'M12 5v14M5 12h14',
  zig: 'M2 15l4-7 4 7 4-7 4 7 4-7',
  wave: 'M2 12q2.5-6 5 0t5 0 5 0 5 0',
  cross: 'M6 6l12 12M18 6 6 18',
  half: 'M3 16a9 9 0 0 1 18 0z',
  donut: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  arrow: 'M4 20 20 4M14 4h6v6M4 14v6h6',
  ring: 'M12 10a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM8.5 10 12 3l3.5 7',
  kiss: 'M2 12c3-4 6-4 10-2 4-2 7-2 10 2-3 5-7 7-10 7s-7-2-10-7zM2 12h20',
  gift: 'M3 9h18v4H3zM5 13v8h14v-8M12 9v12M12 9C9 9 7 7 8.5 5.5S12 6 12 9c0-3 2.5-4.5 3.5-3.5S15 9 12 9',
  balloon: 'M12 3a6 6 0 0 0-6 6c0 4 4 7 6 8 2-1 6-4 6-8a6 6 0 0 0-6-6zM12 17v4',
};

interface Tile {
  glyphs: readonly string[];
  seed: number;
  /** Layout cells (0..15) left empty: a tile has 16 - skip.length glyphs (12..20). */
  skip: readonly number[];
}
const TILES: Record<PatternId, Tile> = {
  chat: { glyphs: ['bubble', 'chat', 'plane', 'heart', 'smile', 'mail', 'bell', 'thumb'], seed: 11, skip: [] },
  space: { glyphs: ['planet', 'star', 'rocket', 'moon', 'spark', 'ufo', 'comet', 'star'], seed: 23, skip: [5, 10] },
  nature: { glyphs: ['leaf', 'flower', 'pine', 'mushroom', 'paw', 'mountain', 'sprout', 'leaf'], seed: 37, skip: [3] },
  weather: { glyphs: ['sun', 'cloud', 'rain', 'bolt', 'flake', 'umbrella', 'drop', 'rainbow', 'wind'], seed: 41, skip: [6, 9] },
  geometry: { glyphs: ['tri', 'square', 'circle', 'diamond', 'hex', 'plus', 'zig', 'wave', 'cross', 'half', 'donut'], seed: 53, skip: [] },
  love: { glyphs: ['heart', 'arrow', 'ring', 'kiss', 'gift', 'balloon', 'spark', 'flower'], seed: 67, skip: [12, 1, 14] },
};

/** Old pattern ids (before 2026-12) -> the nearest new tile. Anything else unknown -> 'geometry'. */
const OLD: Record<string, PatternId> = { snow: 'weather', dots: 'geometry', waves: 'weather', diamonds: 'geometry', plus: 'geometry', doodle: 'nature' };
export function migratePatternId(id: string): PatternId {
  return (PATTERN_IDS as readonly string[]).includes(id) ? (id as PatternId) : (OLD[id] ?? 'geometry');
}

interface Placed {
  glyph: string;
  x: number;
  y: number;
  rot: number;
  scale: number;
}
/** The glyph placements of a tile: a 4x4 grid of 60 px cells, each glyph nudged / turned / scaled by a seeded generator. Pure. */
export function layout(id: PatternId): Placed[] {
  const t = TILES[id];
  let s = t.seed * 2654435761 >>> 0;
  const rnd = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const out: Placed[] = [];
  for (let i = 0; i < 16; i++) {
    const jx = (rnd() - 0.5) * 22;
    const jy = (rnd() - 0.5) * 22;
    const rot = Math.round((rnd() - 0.5) * 60);
    const scale = Math.round((1.05 + rnd() * 0.3) * 100) / 100;
    if (t.skip.includes(i)) continue;
    out.push({ glyph: t.glyphs[(i * 3 + (i >> 2)) % t.glyphs.length]!, x: Math.round(30 + (i % 4) * 60 + jx), y: Math.round(30 + (i >> 2) * 60 + jy), rot, scale });
  }
  return out;
}

const svgCache = new Map<string, string>();
/** The tile as SVG source: black line art at `alpha` (0..1). Light theme uses ~.12 as a background, dark theme ~.55 as a mask. */
export function patternSvg(id: PatternId, alpha: number): string {
  const key = `${id}:${alpha}`;
  let svg = svgCache.get(key);
  if (svg) return svg;
  const placed = layout(id);
  const names = [...new Set(placed.map((p) => p.glyph))];
  const defs = names.map((n, i) => `<path id="${'abcdefghijklmnop'[i]}" d="${GLYPHS[n]}"/>`).join('');
  const uses = placed.map((p) => `<use href="#${'abcdefghijklmnop'[names.indexOf(p.glyph)]}" transform="translate(${p.x} ${p.y}) rotate(${p.rot}) scale(${p.scale}) translate(-12 -12)"/>`).join('');
  svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}"><defs>${defs}</defs><g fill="none" stroke="#000" stroke-opacity="${alpha}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${uses}</g></svg>`;
  svgCache.set(key, svg);
  return svg;
}
/** CSS `url(...)` value of the tile (a data URI: no request, nothing external). */
export const patternUrl = (id: PatternId, alpha: number): string => `url("data:image/svg+xml,${encodeURIComponent(patternSvg(id, alpha))}")`;
