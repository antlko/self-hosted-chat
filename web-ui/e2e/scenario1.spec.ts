import { expect, newUser, pair, test, shot } from './fixtures';

test('1. admin setup, New chat, invite link, B joins, both show Verified', async ({ browser, stack }, info) => {
  const { a, b } = await pair(browser, stack);
  await expect(a.page.getByRole('button', { name: 'Verified' })).toBeVisible();
  await expect(b.page.getByRole('button', { name: 'Verified' })).toBeVisible();
  await shot(a.page, `e2e/screenshots/${info.project.name}-a-chat.png`);
  void newUser;
});
