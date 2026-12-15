/**
 * Profile background ids (ADR-016, PROTOCOL.md 5c): the ONLY values a `profile` body may carry in `bg`. A built-in wallpaper preset id
 * (still or animated `fx-*`), `c-<palette id>` (a palette colour; the prefix keeps the two id spaces apart, `sky` / `mint` / `rose` / `slate`
 * exist in both) or `pf-<season>` (the four seasonal animated backgrounds, `features/profilebg`). The list is a copy: `features/wallpaper/model.ts` (PRESETS) and `features/colors/palette.ts` (PALETTE) own the art, and
 * `profilebg.test.ts` fails when the lists drift. An id is never renamed or removed; additions go to the end here AND in the feature.
 * The engine stores and forwards only these strings; the UI maps them to CSS from its own tables, never from the wire value.
 */
export const PROFILE_BG_IDS: readonly string[] = [
  'sky', 'dusk', 'mint', 'sand', 'ocean', 'berry', 'forest', 'peach', 'slate', 'aurora', 'candy', 'graphite',
  'lagoon', 'sunset', 'lavender', 'citrus', 'night', 'rose', 'emerald', 'cosmos',
  'fx-aurora', 'fx-shimmer', 'fx-bokeh', 'fx-waves', 'fx-stars', 'fx-snow', 'fx-rain', 'fx-embers',
  'c-azure', 'c-sky', 'c-teal', 'c-mint', 'c-lime', 'c-amber', 'c-coral', 'c-ruby', 'c-rose', 'c-orchid', 'c-violet', 'c-indigo', 'c-slate', 'c-cocoa',
  'pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer',
];
/** The four seasonal animated profile backgrounds (drawn by `features/profilebg`, not wallpaper presets). Older clients decode them to '' (nothing). */
export const SEASON_BG_IDS: readonly string[] = ['pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer'];
export const isSeasonBg = (v: unknown): boolean => typeof v === 'string' && SEASON_BG_IDS.includes(v);
const KNOWN = new Set(PROFILE_BG_IDS);
/** Shape of an id on the wire (<= 16 characters). */
export const PROFILE_BG_SHAPE = /^[a-z][a-z0-9-]{0,15}$/;
/** A known id (own-object lookup in a Set: `__proto__`, `constructor`... are not members). */
export const isKnownProfileBg = (v: unknown): v is string => typeof v === 'string' && KNOWN.has(v);

/**
 * Wire -> `bg` of a profile body. undefined = not announced / malformed (the stored value stays); '' = none (also an id this build does not know:
 * a newer client's background shows nothing here, the chat's own background applies); else a known id.
 */
export function decodeProfileBg(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  if (v === '') return '';
  if (!PROFILE_BG_SHAPE.test(v)) return undefined;
  return KNOWN.has(v) ? v : '';
}
