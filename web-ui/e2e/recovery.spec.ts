import { expect, newUser, openSettingsFromMenu, pair, send, test } from './fixtures';

test('recovery code: create it in Settings (retype the last group), wipe, restore on a fresh browser, peer keeps talking; the code works once', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'before the restore');
  await expect(b.page.locator('.msg .text')).toHaveText(['before the restore']);

  // Settings > Recovery code > Create code: shown once, closable only after the last group is retyped
  await openSettingsFromMenu(a.page);
  await expect(a.page.locator('.screen .settings')).toBeVisible();
  await expect(a.page.getByText('No code yet.')).toBeVisible();
  await a.page.getByRole('button', { name: 'Create code' }).click();
  await expect(a.page.getByText('Anyone with this code can take over your account.')).toBeVisible();
  const groups = await a.page.locator('.rec-group').allTextContents();
  expect(groups).toHaveLength(8);
  const code = groups.join(' ');
  const done = a.page.getByRole('button', { name: 'I saved the code' });
  await expect(done).toBeDisabled();
  await a.page.getByLabel(/type the last group/i).fill('ZZZZ');
  await expect(a.page.getByText('does not match')).toBeVisible();
  await expect(done).toBeDisabled();
  await a.page.getByLabel(/type the last group/i).fill(groups[7]!.toLowerCase());
  await done.click();
  await expect(a.page.getByText(/^Created on /)).toBeVisible();
  await expect(a.page.getByText(code)).toHaveCount(0); // never shown again

  // a fresh browser: first screen > Restore with recovery code (a typo is caught before any request)
  const a2 = await newUser(browser, stack, 'Alice');
  await a2.page.goto('/');
  await a2.page.getByRole('button', { name: 'Restore with recovery code' }).click();
  const input = a2.page.getByLabel('Recovery code');
  await input.fill(code.slice(0, -1) + (code.endsWith('A') ? 'B' : 'A'));
  await a2.page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(a2.page.getByRole('alert')).toContainText('has a typo');
  await input.fill(code.toLowerCase().replace(/ /g, '-'));
  await expect(input).toHaveValue(code);
  await a2.page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(a2.page.getByText('Your code was used')).toBeVisible({ timeout: 60_000 });
  await a2.page.getByRole('button', { name: 'Skip' }).click();
  await expect(a2.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(a2.page.locator('.chatlist .row')).toHaveCount(1, { timeout: 30_000 });

  // the restored device has the chat but no history; Bob was not blocked by a key-change warning and can still write
  await a2.page.locator('.chatlist .row').first().click();
  await expect(a2.page.locator('.msg .text')).toHaveCount(0); // no history
  await send(b, 'hello again');
  await expect(b.page.locator('.msg .text').last()).toHaveText('hello again');
  await expect(b.page.getByText(/security code changed/)).toHaveCount(0);

  // the code is single use: a third browser gets a calm, generic answer
  const c = await newUser(browser, stack, 'Mallory');
  await c.page.goto('/');
  await c.page.getByRole('button', { name: 'Restore with recovery code' }).click();
  await c.page.getByLabel('Recovery code').fill(code);
  await c.page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(c.page.getByRole('alert')).toContainText('No account was found for this code');
});
