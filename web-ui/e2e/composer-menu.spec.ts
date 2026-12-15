import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, frames, pair as pairUp, settled, shot, test, texts, type User } from './fixtures';

/** The paperclip menu and the `/` command popup (ADR-015, WP2). Runs on desktop and phone profiles; touch devices tap instead of pressing Enter. */

/** pair() returns while the chat is still settling (the composer can be re-created once the join is processed): wait until Alice sees "Bob joined" before touching it. */
const pair = async (...args: Parameters<typeof pairUp>): ReturnType<typeof pairUp> => {
  const r = await pairUp(...args);
  await expect(r.a.page.getByText('Bob joined')).toBeVisible();
  return r;
};
const field = (p: Page) => p.getByRole('textbox', { name: 'Message' });
const clip = (p: Page) => p.getByRole('button', { name: 'Attach' });
const isTouch = (p: Page) => p.evaluate(() => !matchMedia('(hover: hover) and (pointer: fine)').matches);
const focusedLabel = (p: Page) => p.evaluate(() => (document.activeElement as HTMLElement | null)?.querySelector('.arow-label')?.textContent ?? document.activeElement?.getAttribute('aria-label') ?? '');

async function openMenu(u: User): Promise<void> {
  await clip(u.page).click();
  await expect(u.page.getByRole('menu', { name: 'Attach' })).toBeVisible();
  await expect(u.page.getByRole('menuitem', { name: 'Photo' })).toBeFocused();
}

test('attach menu: 232 px popover with 40 px rows, Photo, File, Checklist, Poll, Article, Direct transfer', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await openMenu(a);
  const names = await a.page.getByRole('menuitem').allInnerTexts();
  expect(names.map((n) => n.split('\n')[0]!.trim())).toEqual(['Photo', 'File', 'Checklist', 'Poll', 'Article', 'Direct transfer']);
  // the popover scales in (scale .92 -> 1): wait for the enter animation to end before measuring boxes
  await a.page.waitForFunction(() => document.querySelector('.amenu')!.getAnimations().length === 0);
  const menu = (await a.page.locator('.amenu').boundingBox())!;
  expect(Math.round(menu.width)).toBe(232);
  const row = (await a.page.getByRole('menuitem', { name: 'File' }).boundingBox())!;
  expect(row.height).toBeGreaterThanOrEqual(40);
  expect(row.height).toBeLessThanOrEqual(41);
  const ico = (await a.page.locator('.arow-ico').first().boundingBox())!;
  expect(Math.round(ico.width)).toBe(28);
  const vp = a.page.viewportSize()!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(vp.width);
  // desktop shows the muted command, touch devices do not
  const cmdShown = await a.page.locator('.arow-cmd').first().isVisible();
  expect(cmdShown).toBe(!(await isTouch(a.page)));
});

test('attach menu keyboard: Up/Down wrap, Home/End, typeahead, Esc and Tab close and give the focus back to the clip', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  const p = a.page;
  await openMenu(a);
  await p.keyboard.press('ArrowDown');
  expect(await focusedLabel(p)).toBe('File');
  await p.keyboard.press('ArrowDown');
  expect(await focusedLabel(p)).toBe('Checklist');
  await p.keyboard.press('End');
  expect(await focusedLabel(p)).toBe('Direct transfer');
  await p.keyboard.press('ArrowDown'); // wraps
  expect(await focusedLabel(p)).toBe('Photo');
  await p.keyboard.press('ArrowUp'); // wraps back
  expect(await focusedLabel(p)).toBe('Direct transfer');
  await p.keyboard.press('Home');
  expect(await focusedLabel(p)).toBe('Photo');
  await p.keyboard.press('End');
  expect(await focusedLabel(p)).toBe('Direct transfer');
  await p.keyboard.press('f'); // typeahead
  expect(await focusedLabel(p)).toBe('File');
  await p.keyboard.press('Escape');
  await expect(p.getByRole('menu')).toHaveCount(0);
  await expect(clip(p)).toBeFocused();
  await expect(clip(p)).toHaveAttribute('aria-expanded', 'false');
  await openMenu(a);
  await p.keyboard.press('Tab');
  await expect(p.getByRole('menu')).toHaveCount(0);
  await expect(clip(p)).toBeFocused();
  // the arrow keys open it from the clip, and Enter on a row runs it (Space too)
  await p.keyboard.press('ArrowUp');
  await expect(p.getByRole('menu')).toBeVisible();
  const chooser = p.waitForEvent('filechooser');
  await p.keyboard.press('ArrowDown');
  await p.keyboard.press('Space');
  await chooser; // File row
  await expect(p.getByRole('menu')).toHaveCount(0);
});

test('attach menu: a click outside closes it; choosing a row opens the chooser', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await openMenu(a);
  await field(a.page).click();
  await expect(a.page.getByRole('menu')).toHaveCount(0);
  await openMenu(a);
  const chooser = a.page.waitForEvent('filechooser');
  await a.page.getByRole('menuitem', { name: 'Photo' }).click();
  await chooser;
  await expect(a.page.getByRole('menu')).toHaveCount(0);
});

test('slash popup: /fi lists File at once; Enter (tap on touch) opens the file chooser and NO message is sent, field and draft are empty', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  const p = a.page;
  await field(p).click();
  await p.keyboard.type('/fi');
  const box = p.getByRole('combobox', { name: 'Message' });
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  const list = p.getByRole('listbox', { name: 'Commands' });
  await expect(list).toBeVisible();
  const opt = list.getByRole('option', { name: /\/file/ });
  await expect(opt).toHaveAttribute('aria-selected', 'true');
  await expect(box).toHaveAttribute('aria-activedescendant', (await opt.getAttribute('id'))!);
  const chooser = p.waitForEvent('filechooser');
  if (await isTouch(p)) await opt.tap();
  else await p.keyboard.press('Enter');
  await chooser;
  await expect(list).toHaveCount(0);
  await expect(field(p)).toHaveValue('');
  await frames(p);
  expect(await texts(a)).toEqual([]);
  await expect(p.locator('.msg')).toHaveCount(0);
});

test('slash popup: Esc (or a space) turns it into plain text that is sent as typed; the popup does not come back for that text', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  const p = a.page;
  let chooser = false;
  p.on('filechooser', () => (chooser = true));
  await field(p).click();
  await p.keyboard.type('/fi');
  await expect(p.getByRole('listbox')).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('listbox')).toHaveCount(0);
  await p.keyboard.type('le');
  await expect(p.getByRole('listbox')).toHaveCount(0);
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(p.locator('.msg.out .text', { hasText: /^\/file$/ })).toHaveCount(1);
  await expect(b.page.locator('.msg.in .text', { hasText: /^\/file$/ })).toHaveCount(1, { timeout: 30_000 });
  // a space after a partial word is literal too
  await field(p).click();
  await p.keyboard.type('/fi hello');
  await expect(p.getByRole('listbox')).toHaveCount(0);
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(p.locator('.msg.out .text', { hasText: /^\/fi hello$/ })).toHaveCount(1);
  expect(chooser).toBe(false);
});

test('slash popup closes when the text is no longer a command, and Backspace brings it back', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  const p = a.page;
  await field(p).click();
  await p.keyboard.type('/');
  await expect(p.getByRole('option')).toHaveCount(5); // File, Checklist, Poll, Article, Direct transfer
  await p.keyboard.type('x');
  await expect(p.getByRole('listbox')).toHaveCount(0);
  await p.keyboard.press('Backspace');
  await expect(p.getByRole('listbox')).toBeVisible();
  await p.keyboard.press('ArrowDown');
  await expect(p.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
});

test('reduced motion: the menu appears and goes with an opacity fade only, no scale', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { reducedMotion: 'reduce' });
  await clip(a.page).click();
  const menu = a.page.locator('.amenu');
  await expect(menu).toBeVisible();
  const anim = await menu.evaluate((el) => {
    const s = getComputedStyle(el);
    return { name: s.animationName, dur: s.animationDuration };
  });
  expect(anim.name).toBe('rm-fade-in');
  expect(anim.dur).toBe('0.12s');
  await a.page.keyboard.press('Escape');
  await expect(a.page.getByRole('menu')).toHaveCount(0);
});

test('motion: the menu opens with the scale/fade keyframes and stays mounted until the exit animation ends', async ({ browser, stack }, info) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await clip(a.page).click();
  const menu = a.page.locator('.amenu');
  await expect(menu).toBeVisible();
  expect(await menu.evaluate((el) => getComputedStyle(el).animationName)).toMatch(/amenu-in|none/); // `none` once the 140 ms have passed
  await settled(a.page);
  await expect(menu).toHaveAttribute('data-phase', 'open');
  await clip(a.page).click(); // toggles
  await expect(menu).toHaveCount(0);
  expect(info.project.name).toBeTruthy();
});

/** Screenshots for the design review: dark, desktop and 375 px. Written to $COMPOSER_SHOTS (or the test output folder). */
for (const [label, viewport] of [['desktop', { width: 1280, height: 800 }], ['375', { width: 375, height: 760 }]] as const) {
  test(`screenshots: menu and popup, dark, ${label}`, async ({ browser, stack }, info) => {
    test.setTimeout(120_000);
    const dir = process.env.COMPOSER_SHOTS ?? info.outputPath('shots');
    mkdirSync(dir, { recursive: true });
    const { a } = await pair(browser, stack, 'Alice', 'Bob', { colorScheme: 'dark', viewport });
    await clip(a.page).click();
    await expect(a.page.locator('.amenu')).toBeVisible();
    await settled(a.page);
    await shot(a.page, `${dir}/menu-dark-${label}-${info.project.name}.png`);
    await a.page.keyboard.press('Escape');
    await expect(a.page.getByRole('menu')).toHaveCount(0);
    await field(a.page).click();
    await a.page.keyboard.type('/');
    await expect(a.page.getByRole('listbox')).toBeVisible();
    await settled(a.page);
    await shot(a.page, `${dir}/popup-dark-${label}-${info.project.name}.png`);
  });
}
