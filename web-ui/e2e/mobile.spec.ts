import { expect, pair, test, settled } from './fixtures';

test('mobile: single pane, slide navigation, browser back, no overflow at 320px', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  const p = a.page;
  const main = p.locator('.main');
  const side = p.locator('.sidebar');
  await expect(main).toBeVisible();
  const vw = await p.evaluate(() => innerWidth);
  // chat is open: main covers the screen
  // wait for the slide-in to finish (on a slow machine the first sample is mid-animation)
  await expect.poll(() => main.evaluate((e) => Math.round(e.getBoundingClientRect().left))).toBe(0);
  await main.getByRole('button', { name: 'Back' }).click(); // scoped: the New chat / Invite panels may still be sliding out
  await expect(main).toBeHidden();
  await expect(side).toBeVisible();
  await expect(p.locator('.row').first()).toBeVisible();
  await p.locator('.row').first().click();
  await expect(main).toBeVisible();
  await expect(p.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await p.goBack(); // browser back returns to the list
  await expect(main).toBeHidden();
  expect(vw).toBeLessThan(768);
  await p.setViewportSize({ width: 320, height: 640 });
  await settled(p);
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await p.locator('.row').first().click();
  await settled(p);
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const ta = (await p.getByRole('textbox', { name: 'Message' }).boundingBox())!;
  expect(ta.x + ta.width).toBeLessThanOrEqual(320);
  const fs = await p.getByRole('textbox', { name: 'Message' }).evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(fs).toBeGreaterThanOrEqual(16);
  // touch: Enter inserts a newline instead of sending
  const box = p.getByRole('textbox', { name: 'Message' });
  await box.fill('a');
  await box.press('Enter');
  await box.type('b');
  await expect(box).toHaveValue('a\nb');
});
