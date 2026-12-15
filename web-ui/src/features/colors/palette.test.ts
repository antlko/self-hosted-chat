import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PALETTE, THEME, contrast, paletteById, sanitizeColorId } from './palette';
import { ccStrings } from './strings';

const AA = 4.5;

describe('palette: WCAG contrast in both themes', () => {
  for (const p of PALETTE) {
    for (const mode of ['light', 'dark'] as const) {
      it(`${p.id} ${mode}: every text on its tint is AA`, () => {
        const th = THEME[mode];
        const c = p[mode];
        expect(contrast(th.text, c.bubble), 'text on my bubble').toBeGreaterThanOrEqual(AA);
        expect(contrast(th.text2, c.bubble), 'secondary text on my bubble').toBeGreaterThanOrEqual(AA);
        expect(contrast(c.accent, c.bubble), 'link on my bubble').toBeGreaterThanOrEqual(AA);
        expect(contrast(th.text, c.row), 'text on the row').toBeGreaterThanOrEqual(AA);
        expect(contrast(th.text2, c.row), 'preview on the row').toBeGreaterThanOrEqual(AA);
        expect(contrast(c.accent, c.row), 'accent text on the row').toBeGreaterThanOrEqual(AA);
        expect(contrast(th.text, c.list)).toBeGreaterThanOrEqual(AA);
        expect(contrast(th.text2, c.list), 'preview on the panel').toBeGreaterThanOrEqual(AA);
        expect(contrast(c.accent, c.list)).toBeGreaterThanOrEqual(AA);
        expect(contrast(th.accentFg, c.accent), 'button text on accent').toBeGreaterThanOrEqual(AA);
        expect(contrast(c.accent, th.panel), 'accent text on the app panel').toBeGreaterThanOrEqual(AA);
      });
    }
    it(`${p.id}: white initials on both avatar stops are AA`, () => {
      for (const stop of p.avatar) expect(contrast('#ffffff', stop)).toBeGreaterThanOrEqual(AA);
    });
  }
  it('14 unique ids, a name in every language, ids sanitised', () => {
    expect(new Set(PALETTE.map((p) => p.id)).size).toBe(PALETTE.length);
    expect(PALETTE.length).toBe(14);
    for (const l of ['en', 'ru', 'uk'] as const) for (const p of PALETTE) expect((ccStrings[l] as Record<string, string>)[p.id], `${l}.${p.id}`).toBeTruthy();
    expect(Object.keys(ccStrings.ru).sort()).toEqual(Object.keys(ccStrings.en).sort());
    expect(Object.keys(ccStrings.uk).sort()).toEqual(Object.keys(ccStrings.en).sort());
    expect(sanitizeColorId('azure')).toBe('azure');
    for (const bad of ['', 'AZURE', '#fff', 'url(x)', 5, null, {}]) expect(sanitizeColorId(bad)).toBe('');
    expect(paletteById('nope')).toBeUndefined();
  });
  it('colors.css carries exactly the palette values (regenerate: node scripts/gen-colors-css.mjs)', () => {
    const css = readFileSync(join(process.cwd(), 'src/features/colors/colors.css'), 'utf8');
    for (const p of PALETTE) {
      expect(css).toContain(`[data-cc='${p.id}']`);
      expect(css).toContain(`--cc-accent: light-dark(${p.light.accent}, ${p.dark.accent});`);
      expect(css).toContain(`--cc-bubble: light-dark(${p.light.bubble}, ${p.dark.bubble});`);
      expect(css).toContain(`--cc-row: light-dark(${p.light.row}, ${p.dark.row});`);
      expect(css).toContain(`--cc-list: light-dark(${p.light.list}, ${p.dark.list});`);
    }
    expect(css).toContain(`--cc-text-2: light-dark(${THEME.light.text2}, ${THEME.dark.text2});`);
  });
});
