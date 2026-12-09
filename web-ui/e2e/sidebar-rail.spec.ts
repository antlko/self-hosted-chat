import type { Locator, Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { createInvite, expect, frames, pair, settled, shot, test } from './fixtures';

const SHOTS = '/private/tmp/claude-501/s/237888962966/scratchpad/shots-side';
const VW = 1400;

const width = (l: Locator) => l.evaluate((e) => e.getBoundingClientRect().width);
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function dragTo(p: Page, x: number): Promise<void> {
  const b = (await p.locator('.resizer').boundingBox())!;
  const y = 400;
  await p.mouse.move(b.x + b.width / 2, y);
  await p.mouse.down();
  await p.mouse.move(x, y, { steps: 8 });
  await p.mouse.up();
  await frames(p);
}

test('sidebar: wide list up to 70 %, avatar rail, persistence, keyboard; flat row highlight', async ({ browser, stack }, info) => {
  test.skip(info.project.name.startsWith('mobile'), 'wide screens only');
  mkdirSync(SHOTS, { recursive: true });
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { viewport: { width: VW, height: 800 } });
  const p = a.page;
  await createInvite(a, 'group', 'Team');
  await p.getByRole('button', { name: 'Back' }).click().catch(() => undefined);
  await p.goto(p.url().replace(/\/c\/.*/, '/'));
  const sidebar = p.locator('.sidebar');
  const rows = p.locator('.row');
  await expect(rows).toHaveCount(2);

  // flat row look (hover and selected)
  await p.locator('.row', { hasText: 'Bob' }).click();
  const sel = p.locator('.row.selected');
  await expect(sel).toHaveCount(1);
  const other = p.locator('.row:not(.selected)').first();
  await other.hover();
  await settled(p);
  for (const l of [sel, other]) {
    const s = await l.evaluate((e) => {
      const c = getComputedStyle(e);
      return { r: c.borderRadius, ml: c.marginLeft, mr: c.marginRight, b: c.borderTopWidth, left: e.getBoundingClientRect().left, w: e.getBoundingClientRect().width, lw: e.closest('.rows')!.getBoundingClientRect().width, ll: e.closest('.rows')!.getBoundingClientRect().left };
    });
    expect(s.r).toBe('0px');
    expect(s.ml).toBe('0px');
    expect(s.mr).toBe('0px');
    expect(s.b).toBe('0px');
    expect(s.left).toBe(s.ll);
    expect(s.w).toBe(s.lw);
  }
  for (const theme of ['light', 'dark']) {
    await p.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await other.hover();
    await settled(p);
    await shot(p, `${SHOTS}/hover-selected-${theme}.png`);
  }

  // wide list: ~70 % of the window, chat pane stays usable
  await dragTo(p, VW - 10);
  const wide = await width(sidebar);
  expect(wide).toBeGreaterThan(VW * 0.68);
  expect(wide).toBeLessThanOrEqual(VW * 0.7 + 1);
  expect(await width(p.locator('.main'))).toBeGreaterThanOrEqual(320);
  expect(await noOverflow(p)).toBe(true);
  await shot(p, `${SHOTS}/wide-list-dark.png`);
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await shot(p, `${SHOTS}/wide-list-light.png`);

  // rail: only avatars
  await dragTo(p, 5);
  const rail = await width(sidebar);
  expect(rail).toBeGreaterThanOrEqual(64);
  expect(rail).toBeLessThanOrEqual(100);
  await expect(p.locator('.row-title')).toHaveCount(0);
  await expect(p.locator('.row-preview')).toHaveCount(0);
  await expect(p.locator('.row .av-wrap')).toHaveCount(2);
  await expect(p.locator('.row .av-wrap').first()).toBeVisible();
  await expect(p.getByPlaceholder(/search/i)).toBeHidden();
  await expect(p.getByRole('button', { name: 'Open menu' })).toBeVisible();
  await expect(p.getByRole('link', { name: 'Bob' })).toHaveAttribute('title', 'Bob');
  await expect(p.getByRole('link', { name: 'Bob' })).toHaveAttribute('aria-current', 'page');
  expect(await noOverflow(p)).toBe(true);
  await shot(p, `${SHOTS}/rail-light.png`);
  await p.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await shot(p, `${SHOTS}/rail-dark.png`);

  // an avatar opens its chat; New chat is reachable from the rail
  await p.getByRole('link', { name: 'Team' }).click();
  await expect(p.getByRole('link', { name: 'Team' })).toHaveAttribute('aria-current', 'page');
  await expect(p.getByRole('button', { name: 'New chat' })).toBeVisible();

  // persistence across reload
  await p.reload();
  await expect(p.locator('.row .av-wrap').first()).toBeVisible();
  expect(await width(sidebar)).toBeLessThanOrEqual(100);
  await expect(p.locator('.row-title')).toHaveCount(0);

  // keyboard: Enter/dblclick toggle, ArrowRight leaves the rail, End = widest, Home = rail
  const sep = p.getByRole('separator');
  await sep.focus();
  await p.keyboard.press('ArrowRight');
  await expect(p.locator('.row-title').first()).toBeVisible();
  expect(await width(sidebar)).toBe(260);
  await p.keyboard.press('End');
  await expect.poll(() => width(sidebar)).toBeGreaterThan(VW * 0.68);
  await p.keyboard.press('Home');
  await expect(p.locator('.row-title')).toHaveCount(0);
  await sep.dblclick();
  await expect(p.locator('.row-title').first()).toBeVisible();
  expect(await width(sidebar)).toBe(340);
  await p.reload();
  await expect(p.locator('.row-title').first()).toBeVisible();
  expect(await width(sidebar)).toBe(340);
});
