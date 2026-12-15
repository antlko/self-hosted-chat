import { adminWithChats, row, snap } from './chatsetup';
import { expect, pair, send, settled, test } from './fixtures';

/** Context menus: no frame on the target, a dimmed scrim with a hole around it, no divider lines between rows. */
test('message menu: no outline on the bubble, scrim around it, no dividers, narrow list; row menu matches', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { colorScheme: 'dark' });
  await send(a, 'menu target');
  const msg = b.page.locator('.msg', { has: b.page.locator('.text', { hasText: /^menu target$/ }) });
  await expect(msg).toBeVisible({ timeout: 20_000 });
  await msg.locator('.bubble').click({ button: 'right' });
  const menu = b.page.getByRole('menu', { name: 'Message actions' });
  await expect(menu).toBeVisible();
  await expect(b.page.getByTestId('menu-scrim')).toBeVisible();
  const outline = await msg.locator('.bubble').evaluate((e) => getComputedStyle(e).outlineStyle);
  expect(outline).toBe('none');
  await settled(b.page); // the menu scales in: measure at rest
  const list = menu.locator('.msg-menu-list');
  const w = (await list.boundingBox())!.width;
  expect(w).toBeGreaterThanOrEqual(200);
  expect(w).toBeLessThanOrEqual(222);
  const borders = await list.locator('.msg-menu-item').evaluateAll((els) => els.map((e) => getComputedStyle(e).borderBlockStartWidth));
  expect(borders.every((x) => x === '0px')).toBe(true);
  // the only divider is the single hairline above Delete (menu.css .msg-menu-sep, intentional)
  expect(await menu.locator('hr, [role="separator"]').count()).toBeLessThanOrEqual(1);
  await snap(b.page, 'g1-message-menu-dark');
  await b.page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('chat-row menu uses the same look (scrim, no dividers, 216 px)', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const a = await adminWithChats(browser, stack, ['Bob'], undefined, { colorScheme: 'dark' });
  await row(a.page, 'Bob').click({ button: 'right' });
  const menu = a.page.getByRole('menu', { name: 'Chat actions' });
  await expect(menu).toBeVisible();
  await expect(a.page.getByTestId('menu-scrim')).toBeVisible();
  await settled(a.page);
  const w = (await menu.boundingBox())!.width;
  expect(w).toBeLessThanOrEqual(222);
  const borders = await menu.locator('.msg-menu-item').evaluateAll((els) => els.map((e) => getComputedStyle(e).borderBlockStartWidth));
  expect(borders.every((x) => x === '0px')).toBe(true);
  await snap(a.page, 'g1-row-menu-dark');
});
