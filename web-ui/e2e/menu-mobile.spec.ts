import { expect, pair, send, test } from './fixtures';

test('mobile: a tap opens the action menu next to the bubble (the message stays visible), inside the screen, with the reaction row', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'tap me please');
  const msg = b.page.locator('.msg', { has: b.page.locator('.text', { hasText: /^tap me please$/ }) });
  await expect(msg.locator('.bubble.can-act')).toHaveCount(1, { timeout: 30_000 });
  await msg.locator('.bubble').tap();
  const menu = b.page.locator('.msg-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemcheckbox', { name: 'React with 👍' })).toBeVisible();
  const m = (await menu.boundingBox())!;
  const bub = (await msg.locator('.bubble').boundingBox())!;
  const vp = b.page.viewportSize()!;
  expect(m.y >= bub.y + bub.height - 1 || m.y + m.height <= bub.y + 1).toBe(true); // not on top of the bubble
  expect(m.x).toBeGreaterThanOrEqual(0);
  expect(m.x + m.width).toBeLessThanOrEqual(vp.width);
  expect(m.y).toBeGreaterThanOrEqual(0);
  expect(m.y + m.height).toBeLessThanOrEqual(vp.height);
  await b.page.getByRole('menuitemcheckbox', { name: 'React with 🔥' }).tap();
  await expect(msg.locator('.rx-chip.mine')).toContainText('🔥');
  await expect(menu).toHaveCount(0);
});
