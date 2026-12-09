/**
 * Chat background (wallpaper): data model and pure functions. Device-local, per chat, never sent anywhere (the server is blind).
 * Built-in wallpapers are GENERATED (CSS gradients + tiny inline SVG patterns): no binary assets.
 */

export type WpKind = 'none' | 'preset' | 'photo';

export interface Wallpaper {
  kind: WpKind;
  /** Preset id (kind 'preset'); '' otherwise. */
  id: string;
  /** 0..100 (0 = sharp). See blurPx(). */
  blur: number;
  /** 0..MAX_DIM (percent of black laid over the picture). */
  dim: number;
  /** Subtle pattern over a preset's gradient. */
  pattern: boolean;
}

export const MAX_DIM = 70;
export const MAX_BLUR_PX = 14;
export const NONE: Wallpaper = { kind: 'none', id: '', blur: 0, dim: 0, pattern: true };

export type PatternId = 'snow' | 'dots' | 'waves' | 'diamonds' | 'plus' | 'doodle';

interface Preset {
  id: string;
  /** Base colour then mesh blobs, per theme. */
  light: [string, string, string, string];
  dark: [string, string, string, string];
  angle: number;
  pattern: PatternId;
}

/** 12 built-ins. The dark variants are deep and low-contrast, so the (opaque) bubbles stay readable in both themes. */
export const PRESETS: readonly Preset[] = [
  { id: 'sky', light: ['#8fc3f0', '#c9e6fb', '#6aa8e8', '#e8f4fd'], dark: ['#16293f', '#1e3a5a', '#0f1d2e', '#264766'], angle: 160, pattern: 'snow' },
  { id: 'dusk', light: ['#c9a0dc', '#f2b8c6', '#8f94e6', '#fde0e8'], dark: ['#2a1c3d', '#4a2a55', '#1a1530', '#3a2450'], angle: 150, pattern: 'dots' },
  { id: 'mint', light: ['#9fdcc0', '#d4f3e3', '#6cc9b0', '#eefaf3'], dark: ['#10302b', '#1b4a3f', '#0b201e', '#215b4d'], angle: 140, pattern: 'waves' },
  { id: 'sand', light: ['#e8d3a8', '#f7ead0', '#d9b98a', '#fdf6e6'], dark: ['#33291a', '#4b3b24', '#221b10', '#5a4730'], angle: 170, pattern: 'diamonds' },
  { id: 'ocean', light: ['#5fb0d8', '#a7dcf0', '#3a86c8', '#d2f0fa'], dark: ['#0c2a3e', '#14425e', '#081a28', '#1a5576'], angle: 180, pattern: 'waves' },
  { id: 'berry', light: ['#d98aa8', '#f2b6cb', '#b86aa0', '#fbdde8'], dark: ['#3a1428', '#5a1f3d', '#240c19', '#6b2849'], angle: 135, pattern: 'plus' },
  { id: 'forest', light: ['#8fbf8a', '#c6e3b8', '#5fa07a', '#e4f3d8'], dark: ['#122a1a', '#1c4228', '#0b1a10', '#25563a'], angle: 165, pattern: 'doodle' },
  { id: 'peach', light: ['#f4b690', '#fbd9bd', '#ec9a8a', '#fdeede'], dark: ['#3a2218', '#573222', '#25150e', '#6a3e2a'], angle: 150, pattern: 'dots' },
  { id: 'slate', light: ['#a9b6c4', '#d4dde6', '#8b9bb0', '#eef2f6'], dark: ['#1a222c', '#27323f', '#10161d', '#313f50'], angle: 175, pattern: 'diamonds' },
  { id: 'aurora', light: ['#8fd9c8', '#b9a8f0', '#7ab8f0', '#f0d0f0'], dark: ['#0f2d33', '#2a2057', '#0a1a2e', '#133d4a'], angle: 155, pattern: 'snow' },
  { id: 'candy', light: ['#f7a8d0', '#a8d8f7', '#f7e0a8', '#d8f7c8'], dark: ['#3a1a35', '#1a3550', '#3a3320', '#1f3a2a'], angle: 145, pattern: 'doodle' },
  { id: 'graphite', light: ['#b4b8be', '#dcdfe3', '#9a9fa8', '#f1f2f4'], dark: ['#15181c', '#20252b', '#0c0e11', '#2a3037'], angle: 160, pattern: 'plus' },
];

export const presetById = (id: string): Preset | undefined => PRESETS.find((p) => p.id === id);

const svgUrl = (body: string): string => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80">${body}</svg>`)}")`;
const S = 'fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
const F = 'fill="#fff" fill-opacity=".14"';

const PATTERNS: Record<PatternId, string> = {
  snow: svgUrl(`<g ${S}><path d="M20 12v16M12 20h16M14.3 14.3l11.4 11.4M25.7 14.3 14.3 25.7"/><path d="M58 52v16M50 60h16M52.3 54.3l11.4 11.4M63.7 54.3 52.3 65.7"/></g><circle cx="60" cy="18" r="2" ${F}/><circle cx="18" cy="62" r="2" ${F}/>`),
  dots: svgUrl(`<circle cx="14" cy="14" r="3" ${F}/><circle cx="54" cy="34" r="3" ${F}/><circle cx="34" cy="64" r="3" ${F}/><circle cx="70" cy="70" r="2" ${F}/>`),
  waves: svgUrl(`<g ${S}><path d="M0 20q10-10 20 0t20 0 20 0 20 0"/><path d="M0 56q10-10 20 0t20 0 20 0 20 0"/></g>`),
  diamonds: svgUrl(`<g ${S}><path d="M20 8l12 12-12 12-12-12z"/><path d="M60 48l12 12-12 12-12-12z"/></g>`),
  plus: svgUrl(`<g ${S}><path d="M20 12v16M12 20h16"/><path d="M60 52v16M52 60h16"/></g>`),
  doodle: svgUrl(`<g ${S}><circle cx="18" cy="18" r="7"/><path d="M50 14l8 14h-16z"/><path d="M10 58q6-8 12 0t12 0"/><rect x="52" y="52" width="14" height="14" rx="3"/></g>`),
};

export interface Look {
  /** CSS `background-image` value and the matching `background-size`. */
  image: string;
  size: string;
}

function gradient(c: Preset['light'], angle: number): string {
  // two soft blobs over a linear base: a cheap mesh gradient
  return `radial-gradient(60% 50% at 15% 10%, ${c[1]} 0%, transparent 70%), radial-gradient(55% 55% at 90% 85%, ${c[3]} 0%, transparent 70%), radial-gradient(50% 45% at 85% 15%, ${c[2]} 0%, transparent 70%), linear-gradient(${angle}deg, ${c[0]}, ${c[2]})`;
}

/** The CSS of a preset for one theme. Pure: same input, same string. Unknown id: null. */
export function presetLook(id: string, dark: boolean, pattern: boolean): Look | null {
  const p = presetById(id);
  if (!p) return null;
  const g = gradient(dark ? p.dark : p.light, p.angle);
  return pattern ? { image: `${PATTERNS[p.pattern]}, ${g}`, size: '80px 80px, cover, cover, cover, cover' } : { image: g, size: 'cover' };
}

export const blurPx = (blur: number): number => Math.round((clamp(blur, 0, 100) / 100) * MAX_BLUR_PX * 10) / 10;
/** Black overlay opacity 0..0.7. */
export const dimOpacity = (dim: number): number => clamp(dim, 0, MAX_DIM) / 100;
/** The art is drawn this much larger than its box on every side, so a blurred edge never shows the layer behind. */
export const bleedPx = (blur: number): number => Math.ceil(blurPx(blur) * 2);

function clamp(n: number, lo: number, hi: number): number {
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo;
}

/** Anything (a stored value, user-edited data) -> a valid Wallpaper. `hasPhoto`: whether photo bytes exist (a photo wallpaper without them is 'none'). */
export function sanitize(v: unknown, hasPhoto = true): Wallpaper {
  if (!v || typeof v !== 'object') return { ...NONE };
  const o = v as Record<string, unknown>;
  const kind = o.kind === 'preset' || o.kind === 'photo' ? o.kind : 'none';
  const id = typeof o.id === 'string' ? o.id : '';
  const base = { blur: clamp(Number(o.blur), 0, 100), dim: clamp(Number(o.dim), 0, MAX_DIM), pattern: o.pattern !== false };
  if (kind === 'preset' && presetById(id)) return { kind, id, ...base };
  if (kind === 'photo' && hasPhoto) return { kind, id: '', ...base };
  return { ...NONE };
}

export const serialize = (w: Wallpaper): string => JSON.stringify({ v: 1, kind: w.kind, id: w.id, blur: w.blur, dim: w.dim, pattern: w.pattern });
export function parse(text: string, hasPhoto = true): Wallpaper {
  try {
    return sanitize(JSON.parse(text), hasPhoto);
  } catch {
    return { ...NONE };
  }
}

export const sameWallpaper = (a: Wallpaper, b: Wallpaper): boolean => a.kind === b.kind && a.id === b.id && a.blur === b.blur && a.dim === b.dim && a.pattern === b.pattern;

// ---- custom photo geometry ------------------------------------------------------------------------------------------

export const PHOTO_MAX_SIDE = 1280;
export const PHOTO_MAX_BYTES = 300_000;
export const PHOTO_QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4] as const;

/** Output size: the longest side brought down to `max`, aspect kept, never upscaled. */
export function fitLongSide(w: number, h: number, max = PHOTO_MAX_SIDE): { w: number; h: number } {
  const long = Math.max(w, h);
  if (!(long > 0)) return { w: 1, h: 1 };
  const k = Math.min(1, max / long);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Encodes with falling quality, then (still too big) with a smaller picture, until the result fits `maxBytes`. Throws when nothing fits. */
export async function encodeUnder(encode: (quality: number, scale: number) => Promise<Uint8Array>, maxBytes = PHOTO_MAX_BYTES): Promise<Uint8Array> {
  let last = 0;
  for (const scale of [1, 0.75, 0.5]) {
    for (const q of PHOTO_QUALITIES) {
      const out = await encode(q, scale);
      last = out.length;
      if (out.length <= maxBytes) return out;
    }
  }
  throw new Error(`photo does not fit (${last} bytes)`);
}
