/**
 * Chat background (wallpaper): data model and pure functions. A custom photo may stay on this device ("for me") or, in a direct chat, be shared
 * as an encrypted JPEG through the media pipeline (ADR-007, update 2026-12-10); a PRESET is shared as plain values: `fold` / `toBody` below are
 * the ordering rule.
 * Built-in wallpapers are GENERATED (a 4-colour mesh drawn by mesh.ts + inline SVG pattern tiles from patterns.ts): no binary assets.
 */
import { WALLPAPER_PHOTO_MAX_BYTES, WALLPAPER_PHOTO_MAX_SIDE } from '../../engine/body';
import { patternUrl, type PatternId } from './patterns';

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

export type { PatternId } from './patterns';

type Mesh4 = readonly [string, string, string, string];
export interface Preset {
  id: string;
  /** The four mesh colours per theme (dark: mid-dark and clearly coloured, they show through the pattern over a base just below them). */
  light: Mesh4;
  dark: Mesh4;
  pattern: PatternId;
  /** Animated built-in (ADR-016): the effect drawn over / into the mesh (fx/effects.ts). The wire carries only the id, like any preset. */
  fx?: boolean;
}

/**
 * 20 built-ins. The first 12 ids are IMMUTABLE (stored and shared values name them; old clients know only these); an id is never renamed or
 * removed. Later ids are additions: an older client shows the default background for them (ADR-007 update 2026-12-14).
 */
export const PRESETS: readonly Preset[] = [
  { id: 'sky', light: ['#7fb8ec', '#cde9fb', '#5f9fe6', '#e6f3fd'], dark: ['#255076', '#24668f', '#24476e', '#266595'], pattern: 'weather' },
  { id: 'dusk', light: ['#c08fdc', '#f6b0c4', '#8a8fe8', '#fcd9e6'], dark: ['#56316a', '#852641', '#2a2e74', '#92254d'], pattern: 'love' },
  { id: 'mint', light: ['#8fd9b8', '#d2f5e2', '#5fc4aa', '#f0fbf5'], dark: ['#336850', '#328256', '#2e5b4f', '#38855b'], pattern: 'nature' },
  { id: 'sand', light: ['#e6cf9f', '#f8ecd0', '#d6b07c', '#fdf5e4'], dark: ['#735d30', '#886d2b', '#664f2f', '#957125'], pattern: 'geometry' },
  { id: 'ocean', light: ['#4fa6d6', '#a0dbf2', '#3a7fc8', '#cdeefb'], dark: ['#274d63', '#27667f', '#273f59', '#24718f'], pattern: 'weather' },
  { id: 'berry', light: ['#d6789c', '#f3b0c8', '#b0609c', '#fcd8e6'], dark: ['#662e44', '#812949', '#51324a', '#92254f'], pattern: 'love' },
  { id: 'forest', light: ['#86bb82', '#cbe6b8', '#55a078', '#e6f4d6'], dark: ['#3b5739', '#4f7138', '#314c3e', '#5d7f36'], pattern: 'nature' },
  { id: 'peach', light: ['#f5ae88', '#fcdcc0', '#ea8f86', '#fff0e0'], dark: ['#804221', '#915520', '#752f28', '#9e5f1c'], pattern: 'chat' },
  { id: 'slate', light: ['#9fb0c2', '#d6dfe8', '#7f92ab', '#eff3f7'], dark: ['#414c58', '#47596a', '#3b444f', '#485e74'], pattern: 'geometry' },
  { id: 'aurora', light: ['#7fd9c4', '#b4a2f2', '#72b4f2', '#f2cdf2'], dark: ['#2f685b', '#3b277f', '#204e7a', '#7d347d'], pattern: 'space' },
  { id: 'candy', light: ['#f7a0cc', '#9fd4f8', '#f8dc9c', '#cff6bf'], dark: ['#852254', '#215d86', '#866721', '#448629'], pattern: 'chat' },
  { id: 'graphite', light: ['#adb2b9', '#dde0e5', '#959ba5', '#f2f3f5'], dark: ['#494c51', '#515761', '#43464c', '#555b66'], pattern: 'geometry' },
  // added 2026-12-14
  { id: 'lagoon', light: ['#5fd0cf', '#a9ecdf', '#4aa8d8', '#e0fbf2'], dark: ['#2b6160', '#2e786a', '#254e63', '#2a8e6d'], pattern: 'nature' },
  { id: 'sunset', light: ['#ff9a76', '#ffd08a', '#e96f9a', '#ffe9c4'], dark: ['#863518', '#8b5d19', '#722540', '#98691b'], pattern: 'weather' },
  { id: 'lavender', light: ['#b9a4ee', '#e4d9fb', '#9a8ae6', '#f6f0ff'], dark: ['#422b7b', '#49288f', '#372b72', '#521ca1'], pattern: 'love' },
  { id: 'citrus', light: ['#f2dc6c', '#cfee8e', '#f7b95a', '#fbf6c0'], dark: ['#796a1f', '#5f7927', '#7a541b', '#8f8522'], pattern: 'chat' },
  { id: 'night', light: ['#6f86d8', '#a8b6ee', '#4a5fb8', '#d3dcf8'], dark: ['#2c3966', '#2c3c7b', '#2d3454', '#2c4388'], pattern: 'space' },
  { id: 'rose', light: ['#f09ab4', '#fbd0dc', '#e07a9c', '#fff0f4'], dark: ['#7c2741', '#902543', '#6c2b41', '#a11c40'], pattern: 'love' },
  { id: 'emerald', light: ['#58c88e', '#aee8c4', '#2fa57a', '#dcf7e8'], dark: ['#2c5c43', '#33744c', '#235140', '#338357'], pattern: 'nature' },
  { id: 'cosmos', light: ['#8a6fe0', '#d08fe8', '#5a78e8', '#f0c8f4'], dark: ['#39296c', '#602b74', '#22326f', '#7a2f82'], pattern: 'space' },
  // animated built-ins, added 2026-12-14 (ADR-016). Ids are at most 16 characters (the wire decoder's cap). An older client shows the default
  // background for them. Colours: the still frame (reduced motion, low-effects mode, hidden page) and the base the effect moves over.
  { id: 'fx-aurora', light: ['#7fd9c4', '#b4a2f2', '#72b4f2', '#f2cdf2'], dark: ['#1f6b5a', '#3b277f', '#204e7a', '#7d347d'], pattern: 'space', fx: true },
  { id: 'fx-shimmer', light: ['#f3b6d6', '#b9c4f6', '#f9dba8', '#bfeaf3'], dark: ['#6a2a55', '#2c3a7a', '#6b4d1f', '#1f5a66'], pattern: 'love', fx: true },
  { id: 'fx-bokeh', light: ['#f7a98f', '#f2c3e0', '#9fb6f4', '#fbe0b0'], dark: ['#7a3320', '#6b2a58', '#2b3b80', '#74541a'], pattern: 'chat', fx: true },
  { id: 'fx-waves', light: ['#4fb4d8', '#8fe0e0', '#3d86c8', '#c4f1f0'], dark: ['#124b63', '#176b73', '#173f6e', '#1b7a80'], pattern: 'weather', fx: true },
  { id: 'fx-stars', light: ['#2f3f8a', '#5a4aa2', '#223572', '#6e5cb0'], dark: ['#0f1538', '#241a4f', '#0b1230', '#2f1f5e'], pattern: 'space', fx: true },
  { id: 'fx-snow', light: ['#5f95d4', '#93bfec', '#4a7fc2', '#b6d6f4'], dark: ['#1c3350', '#25476b', '#1a2b45', '#2a5078'], pattern: 'weather', fx: true },
  { id: 'fx-rain', light: ['#7f98ae', '#a9bccb', '#6c869e', '#c6d3de'], dark: ['#222e3a', '#2b3c4b', '#1d2833', '#32475a'], pattern: 'weather', fx: true },
  { id: 'fx-embers', light: ['#f09a52', '#e9726a', '#f4bd6c', '#d9566c'], dark: ['#4a1d12', '#5c1a2a', '#4f2a10', '#6a2418'], pattern: 'geometry', fx: true },
];

export const presetById = (id: string): Preset | undefined => PRESETS.find((p) => p.id === id);
/** The built-in still presets and the animated ones, in picker order. */
export const STILL_PRESETS: readonly Preset[] = PRESETS.filter((p) => !p.fx);
export const FX_PRESETS: readonly Preset[] = PRESETS.filter((p) => p.fx);
export const isFxPreset = (id: string): boolean => !!presetById(id)?.fx;
/** The shape of a preset id this app accepts from storage or the wire, known or not (an unknown one shows the default background). */
export const PRESET_ID = /^[a-z][a-z0-9-]{0,23}$/;

/** Pattern strength: ~12% dark on the light gradient; ~80% as the mask that lets the gradient through over the dark base just below the gradient. */
export const PATTERN_ALPHA_LIGHT = 0.12;
export const PATTERN_ALPHA_DARK = 0.8;

export interface Look {
  /** The four mesh colours for the theme. */
  colors: Mesh4;
  /** CSS `url(...)` of the pattern tile (a background in light, a mask in dark), or null without pattern. */
  pattern: string | null;
}

/** What to draw for a preset in one theme. Pure: same input, same value. Unknown id: null (the caller shows the default background). */
export function presetLook(id: string, dark: boolean, pattern: boolean): Look | null {
  const p = presetById(id);
  if (!p) return null;
  return { colors: dark ? p.dark : p.light, pattern: pattern ? patternUrl(p.pattern, dark ? PATTERN_ALPHA_DARK : PATTERN_ALPHA_LIGHT) : null };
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
  if (kind === 'preset' && PRESET_ID.test(id)) return { kind, id, ...base };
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

export const PHOTO_MAX_SIDE = 1920;
export const PHOTO_MAX_BYTES = 900_000;
export const PHOTO_QUALITIES = [0.9, 0.85, 0.8, 0.7, 0.6] as const;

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

// ---- shared wallpaper (ADR-007): ordering ---------------------------------------------------------------------------

/** Reference to a shared photo in the media store. The mime is always image/jpeg; no wire string other than the validated ones is kept. */
export interface PhotoRef {
  mediaId: string;
  /** base64url, 32 B */
  key: string;
  /** base64url, 8 B */
  noncePrefix: string;
  ctSha256: string;
  /** plaintext JPEG bytes, 1..WALLPAPER_PHOTO_MAX_BYTES */
  size: number;
  w: number;
  h: number;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
export const isMediaId = (x: unknown): x is string => typeof x === 'string' && UUID.test(x);
const intIn = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
/** Anything -> a valid PhotoRef or null (wire body, stored slot). Same bounds as the decoder in engine/body.ts. */
export function sanitizeRef(v: unknown): PhotoRef | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const b64 = (x: unknown, n: number): x is string => typeof x === 'string' && x.length === n && B64U.test(x);
  if (!isMediaId(o.mediaId) || !b64(o.key, 43) || !b64(o.noncePrefix, 11) || !b64(o.ctSha256, 43)) return null;
  if (!intIn(o.size, 1, WALLPAPER_PHOTO_MAX_BYTES) || !intIn(o.w, 1, WALLPAPER_PHOTO_MAX_SIDE) || !intIn(o.h, 1, WALLPAPER_PHOTO_MAX_SIDE)) return null;
  return { mediaId: o.mediaId, key: o.key, noncePrefix: o.noncePrefix, ctSha256: o.ctSha256, size: o.size, w: o.w, h: o.h };
}
/** Wallpaper + ref pair from storage or the wire: a photo needs a valid ref (else none); a non-photo never has one. */
export function sanitizePair(wpRaw: unknown, refRaw: unknown): { wp: Wallpaper; ref?: PhotoRef } {
  const wp = sanitize(wpRaw, true);
  if (wp.kind !== 'photo') return { wp };
  const ref = sanitizeRef(refRaw);
  return ref ? { wp: { ...wp, id: '', pattern: false }, ref } : { wp: { ...NONE } };
}

/** The shared value of one direct chat plus what decides which later rows may replace it. */
export interface Slot {
  /** A sanitised wallpaper: kind 'photo' only together with `ref`. */
  wp: Wallpaper;
  /** The encrypted photo of a shared kind 'photo' (media reference, re-validated). */
  ref?: PhotoRef;
  /** Seq of the row that set `wp` (-1 = no shared row yet). Rows with a lower or equal seq never apply. */
  seq: number;
  /** Highest `at` accepted from each sender. A liar's huge `at` only blocks that sender's own later changes. */
  lastAt: Record<string, number>;
  /** Catch-up scan has covered every stored row up to this seq (0 = never scanned). */
  upTo: number;
}
export const EMPTY_SLOT: Slot = { wp: NONE, seq: -1, lastAt: {}, upTo: 0 };

/** The decoded wire body (engine/body.ts WallpaperBody) - every field is re-validated here, nothing is trusted. */
export interface WireWallpaper extends Partial<Record<keyof PhotoRef, unknown>> {
  kind?: unknown;
  id?: unknown;
  blur?: unknown;
  dim?: unknown;
  pattern?: unknown;
  at?: unknown;
}
export interface WallpaperRow {
  seq: number;
  sender: string;
  /** The decoded `wallpaper` body (or anything: non-objects are ignored). */
  body: unknown;
}

/** A byte string that is a plausible JPEG within the cap: SOI + a marker at the start, EOI at the end. (Not a decoder; the browser still decodes it.) */
export function isJpeg(b: Uint8Array, max: number = WALLPAPER_PHOTO_MAX_BYTES): boolean {
  return b.length >= 4 && b.length <= max && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
}

/** Wire value -> Wallpaper: 'preset' with a well-formed id (an id this app does not know is kept and shows the default background), else 'none'. Never 'photo'. */
export function fromWire(b: WireWallpaper): Wallpaper {
  return b.kind === 'preset' && typeof b.id === 'string' ? sanitize({ ...b, kind: 'preset' }, false) : { ...NONE };
}

/**
 * Pure reducer. Applies the row iff `seq > slot.seq` AND `at > lastAt[sender]` (see ADR-007 "Ordering"); the slot then becomes the row and
 * `lastAt[sender] = at`. Returns the same slot object when nothing applied. Group-chat rows must be filtered out by the caller.
 */
export function fold<S extends Slot>(slot: S, row: WallpaperRow): { slot: S; applied: boolean } {
  const b = row.body as WireWallpaper | null;
  if (!b || typeof b !== 'object' || !Number.isSafeInteger(row.seq) || row.seq < 0 || typeof row.sender !== 'string' || !row.sender) return { slot, applied: false };
  const at = b.at;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return { slot, applied: false };
  if (row.seq <= slot.seq || at <= (slot.lastAt[row.sender] ?? -1)) return { slot, applied: false };
  const next: S = { ...slot, wp: fromWire(b), seq: row.seq, lastAt: { ...slot.lastAt, [row.sender]: at } };
  delete next.ref;
  if (b.kind === 'photo') {
    const p = sanitizePair({ ...b, kind: 'photo' }, b); // a photo row without a valid reference sets the default background
    next.wp = p.wp;
    if (p.ref) next.ref = p.ref;
  }
  return { slot: next, applied: true };
}

/** The `wallpaper` message body of an Apply. `at` rises strictly per sender (`lastSentAt` = the last `at` this device sent for the chat). */
export function toBody(wp: Wallpaper, lastSentAt: number, now: number = Date.now()) {
  const w = wp.kind === 'preset' ? sanitize(wp, false) : { ...NONE, pattern: false };
  return { v: 1 as const, t: 'wallpaper' as const, kind: w.kind as 'preset' | 'none', id: w.id, blur: w.kind === 'none' ? 0 : w.blur, dim: w.kind === 'none' ? 0 : w.dim, pattern: w.kind === 'none' ? false : w.pattern, at: Math.max(now, lastSentAt + 1) };
}

/** The `wallpaper` body of an Apply with a photo already uploaded (`ref` from the upload result). */
export function toPhotoBody(wp: Wallpaper, ref: PhotoRef, lastSentAt: number, now: number = Date.now()) {
  const w = sanitize({ ...wp, kind: 'photo' }, true);
  return { v: 1 as const, t: 'wallpaper' as const, kind: 'photo' as const, id: '' as const, blur: w.blur, dim: w.dim, pattern: false, at: Math.max(now, lastSentAt + 1), mediaId: ref.mediaId, key: ref.key, noncePrefix: ref.noncePrefix, ctSha256: ref.ctSha256, mime: 'image/jpeg' as const, size: ref.size, w: ref.w, h: ref.h };
}

/** Shared-slot value from storage (or anything): every field re-validated. */
export function sanitizeSlot(v: unknown): Slot {
  if (!v || typeof v !== 'object') return EMPTY_SLOT;
  const o = v as Record<string, unknown>;
  const int = (x: unknown, d: number): number => (typeof x === 'number' && Number.isSafeInteger(x) ? x : d);
  const lastAt: Record<string, number> = {};
  if (o.lastAt && typeof o.lastAt === 'object') {
    for (const [k, x] of Object.entries(o.lastAt as Record<string, unknown>).slice(0, 8)) lastAt[k.slice(0, 64)] = int(x, -1);
  }
  const { wp, ref } = sanitizePair(o.wp, o.ref);
  return { wp, ...(ref ? { ref } : {}), seq: Math.max(-1, int(o.seq, -1)), lastAt, upTo: Math.max(0, int(o.upTo, 0)) };
}
