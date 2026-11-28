import { bubbles, createInvite, expect, joinViaLink, newUser, pair, send, setupAdmin, test, settled, shot } from './fixtures';

/** Key screens saved to e2e/screenshots (light/dark, desktop/mobile). */
test('screenshots of the key screens', async ({ browser, stack }, info) => {
  const mobile = info.project.name.startsWith('mobile');
  const tag = info.project.name;
  const snap = (u: { page: import('@playwright/test').Page }, name: string) => shot(u.page, `e2e/screenshots/${tag}-${name}.png`);
  const { a, b } = await pair(browser, stack);
  await send(a, 'Hello Bob! Check https://example.com/page?x=1 please.');
  await send(a, 'Second message in the same run');
  await send(b, 'Hi Alice');
  await expect(bubbles(a)).toHaveCount(3);
  await expect(a.page.locator('.tick-read').first()).toBeVisible();
  await settled(a.page);
  await snap(a, 'light-chat');
  await a.page.emulateMedia({ colorScheme: 'dark' });
  await settled(a.page);
  await snap(a, 'dark-chat');
  await a.page.emulateMedia({ colorScheme: 'light' });
  if (mobile) {
    await a.page.getByRole('button', { name: 'Back' }).click();
    await settled(a.page);
    await snap(a, 'list');
  }
  // invite screen of a new group
  const link = await createInvite(a, 'group', 'Family');
  await settled(a.page);
  await snap(a, 'invite');
  const c = await newUser(browser, stack, 'Carol');
  await joinViaLink(c, link);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await settled(a.page);
  await snap(a, 'group-chat');
  await a.page.locator('.who').click();
  await settled(a.page);
  await snap(a, 'group-info');
  await a.page.getByRole('button', { name: 'Back' }).last().click();
  await a.page.goto('/settings');
  await settled(a.page);
  await snap(a, 'settings');
  void setupAdmin;
  void b;
});
