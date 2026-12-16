// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SEASON_BG_IDS, canonSeasonBg } from '../../engine/profilebg';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./profilebg.css', import.meta.url), 'utf8');
const settingsCss = readFileSync(new URL('../settings/settings.css', import.meta.url), 'utf8');

/** The header layout contract is plain CSS (profilebg.css): these keep it from being dropped by an edit. The real look is checked in a browser (e2e/profile-bg.spec.ts). */
const rule = (sel: string): string => {
  const i = css.indexOf(`${sel} {`);
  expect(i, `rule ${sel}`).toBeGreaterThanOrEqual(0);
  return css.slice(i, css.indexOf('}', i));
};
const px = (block: string, name: string): number => Number(new RegExp(`${name}:\\s*(\\d+)px`).exec(block)?.[1]);

describe('profilebg.css: a sky above, a ground strip below', () => {
  it.each(['list', 'drawer', 'info'] as const)('the %s header reserves a ground strip that fits the scenery and a fade that is part of it', (v) => {
    const b = rule(`.ph-${v}[data-season='1']`);
    const g = px(b, '--ph-ground');
    const soft = px(b, '--ph-soft');
    expect(g).toBeGreaterThanOrEqual(44); // room for houses, trees and palms
    expect(g).toBeLessThanOrEqual(72); // but not a tall dead block under the tabs
    expect(soft).toBeLessThanOrEqual(g / 2); // the fade never eats more than half of the strip
    if (v === 'info') expect(soft).toBe(0); // a card keeps its hard edge
    else expect(soft).toBeGreaterThan(0); // a header melts into the list
  });
  it('the content rows end above the strip (the padding below them is the strip), for seasons only', () => {
    expect(rule(`.ph-list[data-season='1'] > .ph-content,\n.ph-drawer[data-season='1'] > .ph-content`)).toContain('padding-block-end: var(--ph-ground)');
    expect(rule(`.ph-info[data-season='1'] > .ph-content`)).toContain('var(--ph-ground)');
    // a legacy (non-season) art keeps the old, smaller padding
    expect(rule(`.ph-list[data-has-bg='1'] > .ph-content,\n.ph-drawer[data-has-bg='1'] > .ph-content`)).toContain('padding-block-end: 22px');
    // the Settings profile card keeps its fingerprint chip above the strip too
    expect(settingsCss).toMatch(/\.profile \.ph\[data-has-bg='1'\] > \.ph-content \{[^}]*padding: 0 0 var\(--ph-ground, 0px\)/);
  });
  it('all 12 skies are calm down to the strip (--y1) and only glow inside it (--y2), light and dark', () => {
    for (const id of SEASON_BG_IDS) {
      const b = rule(`.ph-sky[data-s='${canonSeasonBg(id).slice(3)}']`);
      for (const k of ['--l', '--d']) {
        const line = new RegExp(`${k}: linear-gradient\\(([^;]*)\\);`).exec(b)?.[1] ?? '';
        expect(line, `${id} ${k}`).toContain('var(--y1)');
        expect(line, `${id} ${k}`).toContain('var(--y2)');
      }
    }
    expect(css).toMatch(/--y0: calc\(100% - var\(--ph-ground, 30%\)\)/);
  });
  it('the scrim covers the safe zone only and stops at the strip', () => {
    const b = rule(`.ph[data-season='1'] .ph-art::after`);
    expect(b).toContain('calc(100% - var(--ph-ground, 30%))');
    expect(b).toContain('rgba(8, 12, 24, 0)'); // transparent over the ground
  });
});
