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
  it.each(['list', 'drawer'] as const)('the %s header is SKY ONLY: no ground strip (--ph-ground 0), a fade that melts it into the list', (v) => {
    const b = rule(`.ph-${v}[data-season='1']`);
    expect(px(b, '--ph-ground')).toBe(0);
    expect(px(b, '--ph-soft')).toBeGreaterThan(0);
  });
  it.each(['info'] as const)('the %s header reserves a ground strip that fits the scenery and a fade that is part of it', (v) => {
    const b = rule(`.ph-${v}[data-season='1']`);
    const g = px(b, '--ph-ground');
    const soft = px(b, '--ph-soft');
    expect(g).toBeGreaterThanOrEqual(44); // room for houses, trees and palms
    expect(g).toBeLessThanOrEqual(80); // but not a tall dead block under the tabs
    expect(soft).toBeLessThanOrEqual(g / 2); // the fade never eats more than half of the strip
    if (v === 'info') expect(soft).toBe(0); // a card keeps its hard edge
    else expect(soft).toBeGreaterThan(0); // a header melts into the list
  });
  it('the falling things spill only a few px below the header: --ph-over is small (they must fade out before the first row\'s title)', () => {
    for (const sel of ['.ph[data-over=\'1\']', '.ph-drawer[data-over=\'1\']', '.ph-info[data-over=\'1\']']) {
      const over = px(rule(sel), '--ph-over');
      expect(over, sel).toBeGreaterThan(0);
      expect(over, sel).toBeLessThanOrEqual(24);
    }
  });
  it('the content rows end above the strip (the padding below them is the strip), for seasons only', () => {
    expect(rule(`.ph-list[data-season='1'] > .ph-content,\n.ph-drawer[data-season='1'] > .ph-content`)).toContain('padding-block-end: calc(var(--ph-ground) + 18px)');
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
  it('the dark kind has a scrim over the safe zone only (it stops at the strip); the light kind has none, it uses dark ink on a bright sky', () => {
    const b = rule(`:root[data-theme='dark'] .ph[data-season='1'] .ph-art::after`);
    expect(b).toContain('calc(100% - var(--ph-ground, 30%))');
    expect(b).toContain('rgba(8, 12, 24, 0)'); // transparent over the ground
    expect(rule(`.ph[data-season='1'] .ph-art::after`)).toContain('transparent');
  });
  it('the text colour of a seasonal header is one set of variables: dark ink by day, white at night, used by the title, search, tabs, drawer and cards', () => {
    expect(rule(`.ph[data-season='1']`)).toMatch(/--ph-fg: #1[0-9a-f]{5}/); // dark ink
    expect(rule(`:root[data-theme='dark'] .ph[data-season='1']`)).toContain('--ph-fg: #fff');
    for (const sel of [`.ph-list[data-season='1'] .sr-input`, `.ph-list[data-season='1'] .folder-underline`, `.ph-drawer[data-season='1'] .drawer-name`]) expect(css).toContain(sel);
    expect(rule(`.ph-list[data-season='1'] .folder-underline`)).toMatch(/block-size: 3px/); // a clean solid active-tab indicator
    expect(rule(`.ph-list[data-season='1'] .folder-underline`)).not.toMatch(/box-shadow/); // transform-scaled shadows smear
  });
  it('a legacy art behind the list and the drawer gets a frosted, darkened backing under the rows', () => {
    expect(css).toContain(`.ph-list[data-has-bg='1']:not([data-season]) > .ph-content::before`);
    expect(css).toMatch(/backdrop-filter: blur\(10px\)/);
  });
});
