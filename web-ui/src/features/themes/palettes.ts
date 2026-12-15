/**
 * App colour themes (ADR-016, update 2026-12-15). `light` and `dark` are the original themes and live in styles/base.css untouched. Every other
 * theme (two more dark, two more light, and the custom dark / custom light) is DERIVED here from a handful of numbers by one function, so the
 * whole variable set always goes together: surfaces, text, accent, bubbles, danger ... Each text-like colour is pushed (lightness steps) away from
 * the surfaces it is drawn on until its WCAG contrast reaches the target, so a derived theme cannot be unreadable, whatever hue a person picks.
 * themes.test.ts measures every pair for every theme, the custom ones across a sweep of hues and tints.
 *
 * Applied as inline custom properties on <html> (app/prefs.ts); the kind (data-theme) still selects colour-scheme, elevations and canvas art.
 */
import { contrast } from '../colors/palette';

export type Kind = 'light' | 'dark';
export const ALL_THEMES = ['system', 'light', 'dark', 'ocean', 'plum', 'paper', 'mint', 'custom-light', 'custom-dark'] as const;
export type Theme = (typeof ALL_THEMES)[number];
export const isTheme = (v: unknown): v is Theme => typeof v === 'string' && (ALL_THEMES as readonly string[]).includes(v);

/** Numbers behind a derived theme: accent hue/saturation, surface hue/saturation (0..1). */
export interface Spec {
  kind: Kind;
  h: number;
  as: number;
  bh: number;
  bs: number;
}
export const SPECS: Record<'ocean' | 'plum' | 'paper' | 'mint', Spec> = {
  ocean: { kind: 'dark', h: 184, as: 0.72, bh: 203, bs: 0.4 },
  plum: { kind: 'dark', h: 338, as: 0.78, bh: 288, bs: 0.3 },
  paper: { kind: 'light', h: 22, as: 0.7, bh: 38, bs: 0.38 },
  mint: { kind: 'light', h: 168, as: 0.75, bh: 172, bs: 0.34 },
};
export const KIND_OF: Record<Theme, Kind | 'system'> = {
  system: 'system',
  light: 'light',
  dark: 'dark',
  ocean: 'dark',
  plum: 'dark',
  paper: 'light',
  mint: 'light',
  'custom-light': 'light',
  'custom-dark': 'dark',
};

/** The two choices of a custom theme: accent hue 0..359 and background tint 0..1 (0 = neutral grey surfaces, 1 = clearly coloured). */
export interface Custom {
  h: number;
  t: number;
}
export const DEFAULT_CUSTOM: Record<Kind, Custom> = { dark: { h: 262, t: 0.4 }, light: { h: 150, t: 0.35 } };
export const clampCustom = (c: unknown, kind: Kind): Custom => {
  const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
  const n = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const d = DEFAULT_CUSTOM[kind];
  return { h: Math.round(((n(o.h, d.h) % 360) + 360) % 360), t: Math.round(Math.min(1, Math.max(0, n(o.t, d.t))) * 100) / 100 };
};
export const customSpec = (kind: Kind, c: Custom): Spec => ({ kind, h: c.h, as: 0.72, bh: c.h, bs: c.t * (kind === 'dark' ? 0.42 : 0.5) });

// ---- colour maths ---------------------------------------------------------------------------------------------

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
/** hsl (h degrees, s and l 0..1) -> #rrggbb */
export function hsl(h: number, s: number, l: number): string {
  const S = clamp(s, 0, 1);
  const L = clamp(l, 0, 1);
  const a = S * Math.min(L, 1 - L);
  const f = (n: number): string => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (L - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
const rgbOf = (hex: string): [number, number, number] => {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};
export const rgba = (hex: string, a: number): string => `rgba(${rgbOf(hex).join(', ')}, ${a})`;
/** `top` painted with alpha over the opaque `base`. */
export function over(top: string, a: number, base: string): string {
  const t = rgbOf(top);
  const b = rgbOf(base);
  return `#${t.map((c, i) => Math.round(c * a + b[i]! * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
}
/** The lightness of hsl(h, s, l) moved by `dir` (+1 lighter, -1 darker) in 1% steps until it reaches `min` contrast on every background. */
function push(h: number, s: number, l: number, on: readonly string[], min: number, dir: 1 | -1): string {
  let c = hsl(h, s, l);
  for (let i = 0; i < 100 && on.some((b) => contrast(c, b) < min); i++) {
    l = clamp(l + dir * 0.01, 0, 1);
    c = hsl(h, s, l);
  }
  return c;
}

/** Every variable a derived theme sets (all of the colour variables of base.css that differ between themes, plus link / selection / scrim). */
export const VAR_NAMES = [
  '--bg', '--panel', '--chat-bg', '--surface-2', '--input-bg', '--text', '--text-2', '--line', '--hover', '--accent', '--accent-fg', '--accent-soft', '--accent-flash',
  '--sel', '--sel-fg', '--bubble-in', '--bubble-out', '--bubble-text', '--tick', '--pill', '--danger', '--ok', '--warn-bg', '--link', '--selection', '--scrim', '--menu-glass',
] as const;
export type VarName = (typeof VAR_NAMES)[number];
export type Vars = Record<VarName, string>;

/** The colours the preview card of the original light / dark themes draws with. themes.test.ts compares them with styles/base.css. */
export const BASE_PREVIEW: Record<Kind, Record<'--bg' | '--panel' | '--chat-bg' | '--text' | '--text-2' | '--accent' | '--accent-fg' | '--bubble-in' | '--bubble-out' | '--bubble-text', string>> = {
  light: { '--bg': '#ffffff', '--panel': '#ffffff', '--chat-bg': '#e7ecf0', '--text': '#0b0f13', '--text-2': '#6b7782', '--accent': '#2481cc', '--accent-fg': '#ffffff', '--bubble-in': '#ffffff', '--bubble-out': '#d4e8fa', '--bubble-text': '#0b0f13' },
  dark: { '--bg': '#17212b', '--panel': '#1f2c3a', '--chat-bg': '#0e1621', '--text': '#f1f4f7', '--text-2': '#8396a8', '--accent': '#5aaaf0', '--accent-fg': '#07121d', '--bubble-in': '#182533', '--bubble-out': '#2b5278', '--bubble-text': '#f1f4f7' },
};
export const PREVIEW_VARS = ['--bg', '--panel', '--chat-bg', '--text', '--text-2', '--accent', '--accent-fg', '--bubble-in', '--bubble-out', '--bubble-text'] as const;

/** The theme as variables. */
export function derive(p: Spec): Vars {
  const dark = p.kind === 'dark';
  const { h, bh, bs } = p;
  const as = p.as;
  const bg = dark ? hsl(bh, bs, 0.13) : hsl(bh, bs, 0.97);
  const panel = dark ? hsl(bh, bs, 0.175) : hsl(bh, bs, 0.985);
  const chat = dark ? hsl(bh, bs * 1.1, 0.095) : hsl(bh, bs * 0.9, 0.92);
  const input = dark ? hsl(bh, bs, 0.225) : hsl(bh, bs, 0.935);
  const s2 = dark ? chat : hsl(bh, bs, 0.94);
  const bin = dark ? hsl(bh, bs, 0.19) : panel;
  const bout = dark ? hsl(h, as * 0.5, 0.3) : hsl(h, as * 0.6, 0.89);
  const warn = dark ? hsl(45, 0.45, 0.17) : hsl(45, 0.9, 0.9);
  const all = [bg, panel, chat, input, s2, bin, bout];
  const dir = dark ? 1 : -1;
  const text = dark ? hsl(bh, Math.min(bs, 0.3), 0.95) : hsl(bh, Math.min(bs, 0.3), 0.07);
  const text2 = push(bh, bs * 0.6, dark ? 0.72 : 0.42, all, 4.6, dir);
  const fgDark = hsl(h, 0.5, 0.07);
  const fgFor = (a: string): string => (dark && contrast(fgDark, a) >= contrast('#ffffff', a) ? fgDark : '#ffffff');
  let l = dark ? 0.68 : 0.42;
  let accent = hsl(h, as, l);
  for (let i = 0; i < 100 && (all.some((b) => contrast(accent, b) < 4.6) || contrast(fgFor(accent), accent) < 4.6); i++) {
    l = clamp(l + dir * 0.01, 0, 1);
    accent = hsl(h, as, l);
  }
  const fg = fgFor(accent);
  const selBg = dark ? bout : accent;
  const accentSoft = rgba(accent, dark ? 0.16 : 0.12);
  return {
    '--bg': bg,
    '--panel': panel,
    '--chat-bg': chat,
    '--surface-2': s2,
    '--input-bg': input,
    '--text': text,
    '--text-2': text2,
    '--line': dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(0, 0, 0, 0.09)',
    '--hover': dark ? 'rgba(255, 255, 255, 0.06)' : rgba(text2, 0.1),
    '--accent': accent,
    '--accent-fg': fg,
    '--accent-soft': accentSoft,
    '--accent-flash': rgba(accent, dark ? 0.5 : 0.45),
    '--sel': selBg,
    '--sel-fg': dark ? '#ffffff' : fg,
    '--bubble-in': bin,
    '--bubble-out': bout,
    '--bubble-text': text,
    '--tick': push(bh, bs * 0.6, dark ? 0.55 : 0.55, [bin, bout], 3, dir),
    '--pill': rgba(hsl(bh, Math.min(bs, 0.4), dark ? 0.07 : 0.2), dark ? 0.72 : 0.62),
    '--danger': dark ? push(0, 0.95, 0.7, all, 4.6, 1) : push(0, 0.7, 0.5, all, 4.6, -1),
    '--ok': dark ? push(135, 0.5, 0.62, all, 4.6, 1) : push(140, 0.55, 0.34, all, 4.6, -1),
    '--warn-bg': warn,
    '--link': accent,
    '--selection': rgba(accent, dark ? 0.3 : 0.28),
    '--scrim': rgba(hsl(bh, Math.min(bs, 0.5), 0.04), 0.5),
    '--menu-glass': rgba(panel, 0.86),
  };
}
/** The variables of a theme, or null for system / light / dark (base.css owns those). */
export function themeVars(id: Theme, custom: Record<Kind, Custom>): Vars | null {
  if (id === 'ocean' || id === 'plum' || id === 'paper' || id === 'mint') return derive(SPECS[id]);
  if (id === 'custom-dark') return derive(customSpec('dark', custom.dark));
  if (id === 'custom-light') return derive(customSpec('light', custom.light));
  return null;
}
