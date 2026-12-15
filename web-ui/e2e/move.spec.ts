import { expect, newUser, openSettingsFromMenu, pair, send, test } from './fixtures';

test('move to another phone by QR: Settings > Move, the link through the page text, the same six digits on both, the old phone erases itself, the peer keeps talking', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'history stays on the old phone');
  await expect(b.page.locator('.msg .text')).toHaveText(['history stays on the old phone']);

  // the NEW phone: first screen > "Move from another phone" shows the QR, the countdown and the link as text
  const a2 = await newUser(browser, stack, 'Alice');
  await a2.page.goto('/');
  await a2.page.getByRole('button', { name: 'Move from another phone' }).click();
  await expect(a2.page.getByText(/choose "Move to another device" and scan this code/)).toBeVisible();
  await expect(a2.page.locator('.qr svg')).toBeVisible();
  await expect(a2.page.getByRole('timer')).toContainText(/Expires in \d+:\d\d/);
  const link = (await a2.page.locator('.move-link').textContent())!.trim();
  expect(link).toMatch(new RegExp(`^${stack.url}/m#`));

  // the OLD phone: Settings > Move to another device: checks, strong warning, then the paste field (the camera is not needed)
  await openSettingsFromMenu(a.page);
  await a.page.getByRole('button', { name: 'Move to another device' }).click();
  const dialog = a.page.getByRole('dialog', { name: 'Move to another device' });
  await expect(dialog.getByText('Chats, contacts, verifications and your profile move. Message history stays on this phone and is erased with it.')).toBeVisible();
  const cont = dialog.getByRole('button', { name: 'Continue' });
  await expect(cont).toBeVisible({ timeout: 30_000 }); // online and caught up
  await cont.click();
  await expect(dialog.getByText('Anyone who scans this QR code takes over your account. Only scan the code shown by YOUR new phone.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Scan the QR code' })).toHaveCount(0); // not before the warning is accepted
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByLabel('Or paste the link').fill(link);
  await dialog.getByRole('button', { name: 'Use the link' }).click();

  // the same six digits on both phones, both with the two buttons
  await expect(dialog.getByRole('heading', { name: 'Compare the codes' })).toBeVisible();
  await expect(a2.page.getByRole('heading', { name: 'Compare the codes' })).toBeVisible();
  const sasOld = (await dialog.locator('.move-sas').textContent())!;
  const sasNew = (await a2.page.locator('.move-sas').textContent())!;
  expect(sasOld).toMatch(/^\d{3} \d{3}$/);
  expect(sasNew).toBe(sasOld);
  await expect(a2.page.getByText('Check that the same code is shown on both phones. If not, press "The codes differ".')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'The codes differ' })).toBeVisible();

  await dialog.getByRole('button', { name: 'The codes match' }).click();
  await expect(dialog.getByText('Waiting for the other phone…')).toBeVisible();
  await a2.page.getByRole('button', { name: 'The codes match' }).click();

  // the old phone is erased (first-run screen), the new one asks who it becomes
  await expect(a2.page.getByRole('heading', { name: 'Continue as Alice?' })).toBeVisible({ timeout: 60_000 });
  await expect(a.page.getByRole('button', { name: 'English' })).toBeVisible({ timeout: 60_000 }); // erased: the first-run language picker
  await a2.page.getByRole('button', { name: 'Continue' }).click();
  await expect(a2.page.getByRole('button', { name: 'New chat' })).toBeVisible({ timeout: 30_000 });
  await expect(a2.page.locator('.chatlist .row')).toHaveCount(1, { timeout: 30_000 });

  // no history on the new phone; the peer was not blocked by a key-change warning; both directions work
  await a2.page.locator('.chatlist .row').first().click();
  await expect(a2.page.locator('.msg .text')).toHaveCount(0);
  await send(b, 'welcome to the new phone');
  await expect(a2.page.locator('.msg .text').last()).toHaveText('welcome to the new phone', { timeout: 30_000 });
  await send(a2, 'hello from the new phone');
  await expect(b.page.locator('.msg .text').last()).toHaveText('hello from the new phone', { timeout: 30_000 });
  await expect(b.page.getByText(/security code changed/)).toHaveCount(0);
});

test('"The codes differ" on the new phone: nothing is moved, the request is deleted, the new phone returns to the first screen', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const { a } = await pair(browser, stack);
  const a2 = await newUser(browser, stack, 'Alice');
  await a2.page.goto('/');
  await a2.page.getByRole('button', { name: 'Move from another phone' }).click();
  const link = (await a2.page.locator('.move-link').textContent())!.trim();
  await openSettingsFromMenu(a.page);
  await a.page.getByRole('button', { name: 'Move to another device' }).click();
  const dialog = a.page.getByRole('dialog', { name: 'Move to another device' });
  await dialog.getByRole('button', { name: 'Continue' }).click({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await dialog.getByLabel('Or paste the link').fill(link);
  await dialog.getByRole('button', { name: 'Use the link' }).click();
  await expect(a2.page.getByRole('heading', { name: 'Compare the codes' })).toBeVisible();
  await a2.page.getByRole('button', { name: 'The codes differ' }).click();
  await expect(a2.page.getByRole('button', { name: 'Move from another phone' })).toBeVisible(); // back at the first screen
  // the old phone learns that the request is gone, keeps its account and can go on
  await expect(dialog.getByText('The request expired or was cancelled on the other phone. Start again.')).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(a.page.getByRole('button', { name: 'Sign out of this device' })).toBeVisible();
  // a reload of the new phone shows no half-finished move
  await a2.page.reload();
  await expect(a2.page.getByRole('button', { name: 'Move from another phone' })).toBeVisible();
});

test('the erase warning offers "Move to another device" next to "Create recovery code" and hides it offline', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await a.page.goto('/settings');
  await a.page.getByRole('button', { name: 'Sign out of this device' }).click();
  const dialog = a.page.getByRole('dialog', { name: 'Sign out of this device' });
  await expect(dialog.getByRole('button', { name: 'Create recovery code' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Move to another device' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  // offline: the shortcut is hidden (the move needs the server)
  a.net.off();
  await a.page.getByRole('button', { name: 'Sign out of this device' }).click();
  await expect(dialog.getByRole('button', { name: 'Move to another device' })).toHaveCount(0, { timeout: 30_000 });
  await expect(dialog.getByRole('button', { name: 'Erase anyway' }).or(dialog.getByRole('button', { name: 'Sign out' }))).toBeVisible();
  a.net.on();
});
