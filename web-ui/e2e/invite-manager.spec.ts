import { createInvite, expect, newUser, send, setupAdmin, test } from './fixtures';

test('group: no "waiting" status after the first message; invite manager lists, deactivates and deletes links', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  await createInvite(a, 'group', 'Notes');
  await a.page.getByRole('button', { name: 'Done' }).click();
  const status = a.page.locator('.who-status');
  await expect(status).toHaveText('Waiting for someone to join');
  await send(a, 'first note');
  await expect(a.page.locator('.msg .text', { hasText: 'first note' })).toBeVisible();
  await expect(status).not.toHaveText('Waiting for someone to join');
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();

  // the manager route (GroupInfo links to it for admins): the invite made on this device is active and copyable
  const chatPath = new URL(a.page.url()).pathname.replace(/\/$/, '');
  await a.page.goto(`${chatPath}/invites`);
  const rows = a.page.locator('.im-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('.im-status')).toHaveText('Active');
  await expect(rows.first().locator('.invite-actions')).toBeVisible();

  await a.page.getByRole('button', { name: 'New invite link' }).click();
  await expect(rows).toHaveCount(2);

  await rows.first().getByRole('button', { name: 'Deactivate' }).click();
  await a.page.getByRole('dialog').getByRole('button', { name: 'Deactivate' }).click();
  await expect(a.page.locator('.im-row[data-status="revoked"]')).toHaveCount(1);
  await expect(a.page.locator('.im-row[data-status="active"]')).toHaveCount(1);

  await a.page.locator('.im-row[data-status="revoked"]').getByRole('button', { name: 'Delete' }).click();
  await a.page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('.im-status')).toHaveText('Active');
});

test('direct chat nobody has joined: no composer, the invite stays; the header still says waiting', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  await createInvite(a, 'direct');
  await a.page.goto('/');
  await a.page.locator('.rows a.row').first().click();
  await expect(a.page).toHaveURL(/\/c\/[^/]+$/);
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  await expect(a.page.getByTestId('awaiting-peer')).toBeVisible();
  await expect(a.page.locator('.who-status')).toHaveText('Waiting for someone to join');
  await expect(a.page.locator('.waiting-cta').getByRole('button', { name: 'Invite' })).toBeVisible();
});
