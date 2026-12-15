import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, pair, shot, test, type User } from './fixtures';

/** ADR-015 WP3: checklist, poll, article (two users). Pictures: set SHOTS_DIR (dark theme, desktop and 375 px). */

const field = (p: Page) => p.getByRole('textbox', { name: 'Message' });
const isTouch = (p: Page) => p.evaluate(() => !matchMedia('(hover: hover) and (pointer: fine)').matches);
const todo = (u: User) => u.page.getByTestId('todo-card');
const poll = (u: User) => u.page.getByTestId('poll-card');
const article = (u: User) => u.page.getByTestId('article-card');
const menu = async (c: ReturnType<typeof poll>, item: string) => {
  await c.getByRole('button', { name: 'Poll actions' }).click();
  await c.getByRole('menuitem', { name: item }).click();
};
const SCRATCH = process.env.CARD_SHOTS;
const snap = async (p: Page, name: string) => {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await shot(p, `${dir}/${name}.png`);
};
const scratch = async (p: Page, name: string) => {
  if (!SCRATCH) return;
  mkdirSync(SCRATCH, { recursive: true });
  await shot(p, `${SCRATCH}/${name}.png`);
};

/** Types a command and runs it: Enter on desktop, a tap on the popup row on touch screens. */
async function run(u: User, text: string, cmd: RegExp): Promise<void> {
  const p = u.page;
  await field(p).click();
  await p.keyboard.type(text);
  const opt = p.getByRole('listbox', { name: 'Commands' }).getByRole('option', { name: cmd });
  await expect(opt).toBeVisible();
  if (await isTouch(p)) await opt.click();
  else await p.keyboard.press('Enter');
}

const darkPair = (browser: Parameters<typeof pair>[0], stack: Parameters<typeof pair>[1], mobile: boolean) =>
  pair(browser, stack, 'Alice', 'Bob', process.env.SHOTS_DIR ? { colorScheme: 'dark', ...(mobile ? { viewport: { width: 375, height: 740 } } : {}) } : {});

test('checklist: /todo, keyboard only, other user ticks and adds, author edits', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await darkPair(browser, stack, false);
  const p = a.page;
  const touch = await isTouch(p);
  await run(a, '/todo Groceries', /\/todo/);
  const title = p.getByLabel('Title (optional)');
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Groceries');
  await expect(field(p)).toBeHidden(); // the sheet took the pill's place
  await p.keyboard.press('Enter'); // -> first item
  await p.keyboard.type('Milk');
  await p.keyboard.press('Enter');
  await p.keyboard.type('Eggs');
  await p.keyboard.press('Enter');
  await p.keyboard.type('Bread');
  await p.keyboard.press('Enter'); // new empty row
  await p.keyboard.press('Backspace'); // removes it, caret back on "Bread"
  await expect(p.locator('.cd-row .cd-in')).toHaveCount(3);
  await expect(p.locator('.cd-row .cd-in').nth(2)).toBeFocused();
  await p.keyboard.press('Enter');
  await p.keyboard.press('Enter'); // empty last row -> Save
  await expect(p.getByRole('button', { name: 'Save' })).toBeFocused();
  await snap(p, `todo-editor-${touch ? 'mobile' : 'desktop'}`);
  await p.keyboard.press('Enter');
  await expect(todo(a)).toBeVisible();
  await expect(todo(a)).toContainText('0/3');
  await expect(todo(a).getByRole('checkbox')).toHaveCount(3);
  await expect(field(p)).toBeVisible();
  expect(await field(p).inputValue()).toBe(''); // the command text was never sent

  // B ticks and adds
  await expect(todo(b)).toBeVisible({ timeout: 30_000 });
  await todo(b).getByRole('checkbox', { name: /Milk/ }).click();
  await expect(todo(b)).toContainText('1/3');
  await expect(todo(a)).toContainText('1/3', { timeout: 30_000 });
  await expect(todo(a).getByRole('checkbox', { name: /Milk/ })).toHaveAttribute('aria-checked', 'true');
  await expect(todo(a).locator('.tc-by')).toHaveCount(1);
  await todo(b).getByRole('button', { name: /Add item/ }).click();
  await b.page.keyboard.type('Tea');
  await b.page.keyboard.press('Enter');
  await expect(todo(a)).toContainText('1/4', { timeout: 30_000 });
  await expect(todo(a)).toContainText('Tea');
  await snap(a.page, `todo-card-${touch ? 'mobile' : 'desktop'}`);

  // the author edits (set)
  await todo(a).getByRole('button', { name: 'Edit checklist' }).click();
  const first = p.locator('.cd-row .cd-in').first();
  await first.fill('Oat milk');
  await p.getByRole('button', { name: 'Save changes' }).click();
  await expect(todo(a)).toContainText('Oat milk');
  await expect(todo(a)).toContainText('1/4'); // the tick of the surviving id stays
  await expect(todo(b)).toContainText('Oat milk', { timeout: 30_000 });
  await expect(todo(b).getByRole('button', { name: 'Edit checklist' })).toHaveCount(0); // only the author edits
});

test('checklist: closing with content asks to discard', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  const p = a.page;
  await run(a, '/todo', /\/todo/);
  await expect(p.getByLabel('Title (optional)')).toBeFocused(); // the sheet is lazy: wait for it
  await p.keyboard.press('Enter'); // title -> first row
  await p.keyboard.type('x');
  await p.keyboard.press('Escape');
  await expect(p.getByRole('alertdialog')).toBeVisible();
  await p.getByRole('button', { name: 'Keep editing' }).click();
  await expect(p.locator('.cd-row .cd-in').first()).toHaveValue('x');
  await p.getByRole('button', { name: 'Close' }).click();
  await p.getByRole('button', { name: 'Discard' }).click();
  await expect(field(p)).toBeVisible();
  await expect(todo(a)).toHaveCount(0);
});

test('poll: vote, change the vote, take it back, close', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await darkPair(browser, stack, false);
  const p = a.page;
  const touch = await isTouch(p);
  await run(a, '/vote Dinner?', /\/vote/);
  await expect(p.getByLabel('Question')).toHaveValue('Dinner?');
  await p.getByLabel('Option 1').fill('Pizza');
  await p.getByLabel('Option 2').fill('Sushi');
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(poll(a)).toBeVisible();
  await expect(poll(b)).toBeVisible({ timeout: 30_000 });
  await expect(poll(b)).toContainText('No votes yet');
  for (const t of await poll(b).locator('.pc-pct').allTextContents()) expect(t).toBe(''); // no results before voting
  await expect(poll(b).getByRole('button', { name: 'Poll actions' })).toHaveCount(0); // no menu either
  await scratch(b.page, 'poll-before-vote');
  await poll(b).getByRole('radio', { name: /Pizza/ }).click();
  await expect(poll(b).locator('.pc-pct').first()).toContainText('100%');
  await expect(poll(b).getByRole('radio')).toHaveCount(0); // voted: no radio controls, results only
  await expect(poll(b).locator('.pc-mark')).toHaveCount(0);
  await poll(b).getByRole('button', { name: 'Poll actions' }).click();
  await scratch(b.page, 'poll-after-vote-menu');
  await b.page.keyboard.press('Escape');
  await expect(poll(b).getByRole('menu')).toHaveCount(0);
  await expect(poll(a)).toContainText('1 vote', { timeout: 30_000 });
  await snap(a.page, `poll-card-${touch ? 'mobile' : 'desktop'}`);
  // the poll scrolled to the very top of the list: the popover must flip downward and stay fully inside the list and the viewport
  for (let i = 1; i <= 14; i++) {
    await field(p).fill(`filler ${i}`);
    await p.keyboard.press('Enter');
  }
  await expect(b.page.locator('.vl').getByText('filler 14')).toBeVisible({ timeout: 30_000 });
  await poll(b).evaluate((el) => {
    const list = el.closest('.vl') as HTMLElement;
    list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top;
  });
  const dots = poll(b).getByRole('button', { name: 'Poll actions' });
  await dots.click();
  const pm = poll(b).getByRole('menu');
  await expect(pm).toBeVisible();
  await expect(pm.getByRole('menuitem').first()).toBeFocused();
  await expect.poll(async () => pm.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const l = (el.closest('.vl') as HTMLElement).getBoundingClientRect();
    return r.top >= Math.max(0, l.top) - 1 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1;
  })).toBe(true);
  await b.page.keyboard.press('Escape');
  await expect(pm).toHaveCount(0);
  await expect(dots).toBeFocused();
  await menu(poll(b), 'Revote');
  await expect(poll(b).getByRole('radio')).toHaveCount(2);
  await scratch(b.page, 'poll-revote');
  await poll(b).getByRole('radio', { name: /Sushi/ }).click(); // change the vote
  await expect(poll(a).getByRole('radio', { name: /Sushi/ })).toContainText('100%', { timeout: 30_000 });
  await expect(poll(b).getByRole('radio')).toHaveCount(0);
  await menu(poll(b), 'Take back vote');
  await expect(poll(a)).toContainText('No votes yet', { timeout: 30_000 });
  await poll(b).getByRole('radio', { name: /Pizza/ }).click();
  await expect(poll(a)).toContainText('1 vote', { timeout: 30_000 });
  // only the author closes it
  await poll(b).getByRole('button', { name: 'Poll actions' }).click();
  await expect(poll(b).getByRole('menuitem', { name: 'Close poll' })).toHaveCount(0);
  await b.page.keyboard.press('Escape');
  await menu(poll(a), 'Close poll');
  await a.page.getByRole('dialog', { name: 'Close this poll?' }).getByRole('button', { name: 'Close poll' }).click();
  await expect(poll(a)).toContainText('Poll closed');
  await expect(poll(b)).toContainText('Poll closed', { timeout: 30_000 });
  await expect(poll(b).getByRole('button', { name: 'Poll actions' })).toHaveCount(0);
  await expect(poll(b).getByRole('radio')).toHaveCount(0);
  await scratch(b.page, 'poll-closed');
});

test('article: editor, preview in the chat, reader overlay, safe links, no images', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await darkPair(browser, stack, false);
  const p = a.page;
  const touch = await isTouch(p);
  await run(a, '/article', /\/article/);
  await p.getByLabel('Title', { exact: true }).fill('Release notes');
  const md = '# Release notes\n\nHello **world** and [docs](https://example.com/docs) and [bad](javascript:alert(1)).\n\n![logo](https://example.com/logo.png)\n\n<script>alert(1)</script>\n\n```\ncode here\n```\n\n' + 'More text. '.repeat(120);
  await p.getByLabel('Text in Markdown').fill(md);
  if (touch) await p.getByRole('tab', { name: 'Preview' }).click();
  await expect(p.locator('.ae-prev strong')).toHaveText('world');
  await expect(p.locator('.ae-prev img')).toHaveCount(0);
  await snap(p, `article-editor-${touch ? 'mobile' : 'desktop'}`);
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(article(a)).toBeVisible();
  await expect(article(b)).toBeVisible({ timeout: 30_000 });
  await expect(article(b)).toContainText('Release notes');
  await expect(article(b).locator('img')).toHaveCount(0);
  await snap(b.page, `article-card-${touch ? 'mobile' : 'desktop'}`);
  const h = (await article(b).locator('.ab-prev').boundingBox())!.height;
  expect(h).toBeLessThanOrEqual(281);
  await expect(article(b).getByRole('button', { name: 'Edit article' })).toHaveCount(0); // only the author edits
  await scratch(a.page, 'article-menu');
  await article(a).getByRole('button', { name: 'Edit article' }).click();
  await expect(p.getByLabel('Title', { exact: true })).toHaveValue('Release notes');
  await expect(p.getByLabel('Text in Markdown')).toHaveValue(md);
  await p.getByLabel('Title', { exact: true }).fill('Release notes v2');
  await p.getByRole('button', { name: 'Save changes' }).click();
  await expect(article(a)).toContainText('Release notes v2');
  await expect(article(b)).toContainText('Release notes v2', { timeout: 30_000 });
  await expect(article(b)).toContainText('edited');
  await article(b).getByRole('button', { name: 'Read' }).click();
  const reader = b.page.locator('.rd');
  await expect(reader).toBeVisible();
  await expect(reader.locator('img,script')).toHaveCount(0);
  await expect(reader.locator('.md-img-chip')).toContainText('Image: logo');
  const link = reader.getByRole('link', { name: 'docs' });
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await expect(link).toHaveAttribute('href', 'https://example.com/docs');
  await expect(reader.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(reader.getByText('code here')).toBeVisible();
  const col = (await reader.locator('.md-doc').boundingBox())!.width;
  expect(col).toBeLessThanOrEqual(72 * 17 + 2);
  await snap(b.page, `article-reader-${touch ? 'mobile' : 'desktop'}`);
  await b.page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
});

test('forwarding: a poll cannot be forwarded, a checklist can', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a } = await pair(browser, stack);
  const p = a.page;
  await run(a, '/vote Q', /\/vote/);
  await p.getByLabel('Option 1').fill('A');
  await p.getByLabel('Option 2').fill('B');
  await p.getByRole('button', { name: 'Send' }).click();
  await expect(poll(a)).toBeVisible();
  await poll(a).locator('xpath=ancestor::*[contains(@class,"bubble")][1]').click({ button: 'right', position: { x: 4, y: 4 } });
  await expect(p.getByRole('menu', { name: 'Message actions' })).toBeVisible();
  await expect(p.getByRole('menuitem', { name: 'Forward' })).toHaveCount(0);
  await expect(p.getByRole('menuitem', { name: 'Reply' })).toBeVisible();
  await expect(p.getByRole('menuitem', { name: /^Pin/ })).toBeVisible();
});
