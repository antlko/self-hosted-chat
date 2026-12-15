import { createInvite, expect, joinViaLink, newUser, send, setupAdmin, test } from './fixtures';

test('5. group: admin removes a member; the removed member loses access', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  const c = await newUser(browser, stack, 'Carol');
  await setupAdmin(a, stack);
  const link = await createInvite(a, 'group', 'Team');
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await joinViaLink(c, link);
  await expect(c.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(a, 'hello team');
  await expect(b.page.locator('.msg .text', { hasText: 'hello team' })).toBeVisible();
  await expect(c.page.locator('.msg .text', { hasText: 'hello team' })).toBeVisible();
  // admin removes Bob
  await a.page.locator('.who').click();
  const row = a.page.locator('.member', { hasText: 'Bob' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Remove' }).click();
  await a.page.getByRole('dialog', { name: /Remove .* from the group\?/ }).getByRole('button', { name: 'Remove' }).click();
  await expect(a.page.locator('.member', { hasText: 'Bob' })).toHaveCount(0);
  await a.page.getByRole('button', { name: 'Back' }).last().click();
  await send(a, 'after removal');
  await expect(c.page.locator('.msg .text', { hasText: 'after removal' })).toBeVisible({ timeout: 20_000 });
  // Bob sees the closed chat, cannot type, and never receives the new message
  await expect(b.page.getByText('You were removed from this chat').first()).toBeVisible({ timeout: 20_000 });
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  await expect(b.page.locator('.msg .text', { hasText: 'after removal' })).toHaveCount(0);
});
