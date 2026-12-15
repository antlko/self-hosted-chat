/**
 * Profile background ids (ADR-016, PROTOCOL.md 5c): the ONLY values a `profile` body may carry in `bg`. A built-in wallpaper preset id
 * (still or animated `fx-*`), `c-<palette id>` (a palette colour; the prefix keeps the two id spaces apart, `sky` / `mint` / `rose` / `slate`
 * exist in both) or `pf-<season>-<n>` (the seasonal animated backgrounds, three variations per season; the bare `pf-<season>` of v1.12.0 means variation 1; `features/profilebg`). The list is a copy: `features/wallpaper/model.ts` (PRESETS) and `features/colors/palette.ts` (PALETTE) own the art, and
 * `profilebg.test.ts` fails when the lists drift. An id is never renamed or removed; additions go to the end here AND in the feature.
 * The engine stores and forwards only these strings; the UI maps them to CSS from its own tables, never from the wire value.
 */
export const PROFILE_BG_IDS: readonly string[] = [
  'sky', 'dusk', 'mint', 'sand', 'ocean', 'berry', 'forest', 'peach', 'slate', 'aurora', 'candy', 'graphite',
  'lagoon', 'sunset', 'lavender', 'citrus', 'night', 'rose', 'emerald', 'cosmos',
  'fx-aurora', 'fx-shimmer', 'fx-bokeh', 'fx-waves', 'fx-stars', 'fx-snow', 'fx-rain', 'fx-embers',
  'c-azure', 'c-sky', 'c-teal', 'c-mint', 'c-lime', 'c-amber', 'c-coral', 'c-ruby', 'c-rose', 'c-orchid', 'c-violet', 'c-indigo', 'c-slate', 'c-cocoa',
  'pf-autumn', 'pf-winter', 'pf-spring', 'pf-summer',
  'pf-autumn-1', 'pf-autumn-2', 'pf-autumn-3', 'pf-winter-1', 'pf-winter-2', 'pf-winter-3',
  'pf-spring-1', 'pf-spring-2', 'pf-spring-3', 'pf-summer-1', 'pf-summer-2', 'pf-summer-3',
];
export const SEASONS = ['autumn', 'winter', 'spring', 'summer'] as const;
export type Season = (typeof SEASONS)[number];
/** Variations per season. The viewer's theme kind (light / dark) picks the light or the dark rendering of the same id: 4 x 3 x 2 = 24 looks. */
export const SEASON_VARIANTS = 3;
/** The twelve canonical seasonal ids `pf-<season>-<n>` (drawn by `features/profilebg`, not wallpaper presets). Older clients decode them to '' (nothing). */
export const SEASON_BG_IDS: readonly string[] = SEASONS.flatMap((s) => Array.from({ length: SEASON_VARIANTS }, (_, i) => `pf-${s}-${i + 1}`));
/** The four ids of v1.12.0: still valid, each is variation 1 of its season. */
export const LEGACY_SEASON_BG_IDS: readonly string[] = SEASONS.map((s) => `pf-${s}`);
/** A seasonal id (canonical or v1.12.0) -> its season and variation (1..3); anything else null. */
export function seasonOf(v: unknown): { season: Season; n: number } | null {
  if (typeof v !== 'string') return null;
  const m = /^pf-(autumn|winter|spring|summer)(?:-([1-3]))?$/.exec(v);
  return m ? { season: m[1] as Season, n: m[2] ? Number(m[2]) : 1 } : null;
}
export const isSeasonBg = (v: unknown): boolean => seasonOf(v) !== null;
/** `pf-winter` -> `pf-winter-1`; a canonical id or anything else stays as it is. */
export const canonSeasonBg = (v: string): string => {
  const s = seasonOf(v);
  return s ? `pf-${s.season}-${s.n}` : v;
};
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
