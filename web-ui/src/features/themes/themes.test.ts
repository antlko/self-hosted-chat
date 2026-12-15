import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_THEMES, BASE_PREVIEW, DEFAULT_CUSTOM, KIND_OF, VAR_NAMES, clampCustom, derive, customSpec, themeVars, type Custom, type Kind, type Theme } from './palettes';
import { baseTheme, pairs } from './contrastReport.testutil';

/**
 * The original light and dark themes predate this check and must look exactly as they do: the pairs they miss at AA are listed here with the
 * lowest ratio they have today (a new theme gets no such allowance). Lowering one of these numbers is a visible regression.
 */
const LEGACY_FLOOR: Record<Kind, Record<string, number>> = {
  light: {
    'text-2 on --chat-bg': 3.8,
    'text-2 on --input-bg': 4.1,
    'text-2 on --surface-2': 4.0,
    'text-2 on --bubble-out': 3.5,
    'accent on --bg': 4.1,
    'accent on --panel': 4.1,
    'accent on --surface-2': 3.6,
    'accent on --bubble-in': 4.1,
    'accent on --bubble-out': 3.2,
    'link on --bg': 4.1,
    'link on --panel': 4.1,
    'link on --surface-2': 3.6,
    'link on --bubble-in': 4.1,
    'link on --bubble-out': 3.2,
    'accent-fg on accent': 4.1,
    'sel-fg on sel': 4.1,
    'danger on --surface-2': 4.0,
    'danger on --bubble-out': 3.4,
    'ok on --panel': 3.4,
    'tick on --bubble-out': 2.4,
  },
  dark: {
    'text-2 on --input-bg': 4.4,
    'accent on --bubble-out': 3.2,
    'link on --bubble-out': 3.2,
    'text-2 on --bubble-out': 2.6,
    'danger on --bubble-out': 2.9,
    'tick on --bubble-out': 2.5,
  },
};

const CUSTOM_SWEEP: Custom[] = [];
for (let h = 0; h < 360; h += 6) for (const t of [0, 0.25, 0.5, 0.75, 1]) CUSTOM_SWEEP.push({ h, t });

function failures(vars: Record<string, string>, floor: Record<string, number> = {}): string[] {
  return pairs(vars)
    .filter((p) => p.ratio < (floor[p.name] ?? p.min))
    .map((p) => `${p.name}: ${p.ratio.toFixed(2)} < ${floor[p.name] ?? p.min} (${p.fg} on ${p.bg})`);
}

describe('theme contrast', () => {
  it('the original light and dark themes keep the contrast they have today (never below the recorded floor)', () => {
    for (const kind of ['light', 'dark'] as const) {
      const base = baseTheme(kind);
      expect(failures(base, LEGACY_FLOOR[kind]), kind).toEqual([]);
      // the floors are tight: an allowance that is no longer needed must be removed
      const byName = new Map(pairs(base).map((p) => [p.name, p]));
      for (const [name, floor] of Object.entries(LEGACY_FLOOR[kind])) {
        const p = byName.get(name);
        expect(p, `${kind} ${name} exists`).toBeTruthy();
        expect(p!.ratio, `${kind} ${name} is below AA`).toBeLessThan(p!.min);
        expect(p!.ratio - floor, `${kind} ${name} floor is within 0.4 of the real value`).toBeLessThan(0.4);
      }
    }
  });

  for (const id of ALL_THEMES) {
    const vars = themeVars(id, DEFAULT_CUSTOM);
    if (!vars) continue;
    it(`${id}: every pair passes (text 4.5, ticks 3)`, () => {
      expect(Object.keys(vars).sort()).toEqual([...VAR_NAMES].sort());
      expect(failures(vars)).toEqual([]);
    });
  }

  for (const kind of ['light', 'dark'] as const) {
    it(`custom ${kind}: a sweep of 72 hues x 5 tints passes everywhere`, () => {
      const bad: string[] = [];
      for (const c of CUSTOM_SWEEP) {
        const f = failures(derive(customSpec(kind, c)));
        if (f.length) bad.push(`h${c.h} t${c.t}: ${f[0]}`);
      }
      expect(bad.slice(0, 5)).toEqual([]);
    });
  }

  it('kind table: every theme has one and it matches the spec of derived themes', () => {
    expect(Object.keys(KIND_OF).sort()).toEqual([...ALL_THEMES].sort());
    for (const id of ['ocean', 'plum', 'custom-dark'] as Theme[]) expect(KIND_OF[id]).toBe('dark');
    for (const id of ['paper', 'mint', 'custom-light'] as Theme[]) expect(KIND_OF[id]).toBe('light');
  });

  it('the themes are really different (surface, accent) and a dark theme is darker than a light one', () => {
    const ids = ['ocean', 'plum', 'paper', 'mint'] as const;
    const v = ids.map((i) => themeVars(i, DEFAULT_CUSTOM)!);
    expect(new Set(v.map((x) => x['--bg'])).size).toBe(4);
    expect(new Set(v.map((x) => x['--accent'])).size).toBe(4);
    expect(v[0]!['--bg'] < v[2]!['--bg']).toBe(true);
  });

  it('clampCustom turns anything into a valid hue / tint', () => {
    expect(clampCustom(undefined, 'dark')).toEqual(DEFAULT_CUSTOM.dark);
    expect(clampCustom({ h: -30, t: 7 }, 'light')).toEqual({ h: 330, t: 1 });
    expect(clampCustom({ h: 725.4, t: -1 }, 'light')).toEqual({ h: 5, t: 0 });
    expect(clampCustom({ h: 'x', t: NaN }, 'dark')).toEqual(DEFAULT_CUSTOM.dark);
  });
});

describe('base.css', () => {
  it('the preview cards of light and dark draw with the real colours of base.css', () => {
    for (const kind of ['light', 'dark'] as const) for (const [k, v] of Object.entries(BASE_PREVIEW[kind])) expect(baseTheme(kind)[k], `${kind} ${k}`).toBe(v);
  });
  it('every variable a derived theme sets has a default in base.css (menu-glass is the optional glass colour)', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/base.css'), 'utf8');
    for (const v of VAR_NAMES) if (v !== '--menu-glass' && v !== '--selection') expect(css, v).toContain(`${v}:`);
    expect(css).toContain('var(--menu-glass');
    expect(css).toContain('var(--selection)');
  });
});
