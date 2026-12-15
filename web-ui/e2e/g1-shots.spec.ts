import { adminWithChats, pinFromMenu, row, snap } from './chatsetup';
import { expect, pair, send, settled, test } from './fixtures';

/** Pictures for review (dark theme, desktop and 375 px). Does nothing unless SHOTS_DIR is set. */
test.skip(!process.env.SHOTS_DIR, 'set SHOTS_DIR to take the pictures');

for (const [name, vp] of [['desktop', { width: 1100, height: 760 }], ['mobile', { width: 375, height: 740 }]] as const) {
  test(`shots ${name}`, async ({ browser, stack }) => {
    test.setTimeout(240_000);
    const a = await adminWithChats(browser, stack, ['Bob', 'Cara'], 'Team', { colorScheme: 'dark', viewport: vp });
    const p = a.page;
    for (const n of ['Bob', 'Cara']) await pinFromMenu(p, n);
    await settled(p);
    await row(p, 'Bob').click({ button: 'right' });
    await expect(p.getByRole('menu')).toBeVisible();
    await settled(p);
    await snap(p, `g1-row-menu-${name}-dark`);
    await p.keyboard.press('Escape');
    await p.goto('/folders');
    await p.locator('.row-form').first().locator('input').fill('Groups');
    await p.locator('.row-form').first().locator('input').press('Enter');
    await expect(p.locator('.folder-item')).toHaveCount(2);
    await p.locator('.folder-item').nth(1).getByRole('button', { name: /Choose chats/ }).click();
    await settled(p);
    await snap(p, `g1-folder-editor-${name}-dark`);
  });
}

test('shots message menu and pin bar', async ({ browser, stack }) => {
  test.setTimeout(200_000);
  const { a, b } = await pair(browser, stack, 'Alice', 'Bob', { colorScheme: 'dark', viewport: { width: 375, height: 740 }, hasTouch: true, isMobile: true });
  await send(a, 'first pinned');
  await send(a, 'second pinned');
  const msg = (t: string) => b.page.locator('.msg', { has: b.page.locator('.text', { hasText: new RegExp(`^${t}$`) }) });
  await expect(msg('second pinned')).toBeVisible({ timeout: 20_000 });
  await msg('first pinned').locator('.bubble').tap();
  await settled(b.page);
  await snap(b.page, 'g1-message-menu-mobile-dark');
  await b.page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await expect(b.page.getByTestId('pin-bar')).toContainText('first pinned', { timeout: 20_000 });
  await settled(b.page);
  await snap(b.page, 'g1-pin-bar-mobile-dark');
});
