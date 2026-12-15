import { adminWithChats, row, rowTitles } from './chatsetup';
import { expect, openSettingsFromMenu, test } from './fixtures';

/** Folder categories (Direct / Groups), union with explicit chats, a movable "All" tab; the Save / Add buttons keep their text on one line. */
test('a folder with only "Groups" ticked shows only groups; "All" can be moved to the end; the order survives a reload', async ({ browser, stack }) => {
  test.setTimeout(240_000);
  const a = await adminWithChats(browser, stack, ['Bob'], 'Team');
  const p = a.page;
  await openSettingsFromMenu(p);
  await p.getByRole('button', { name: 'Set up folders' }).click();
  const form = p.locator('.row-form').first();
  await form.locator('input').fill('Groups');
  const add = form.getByRole('button', { name: 'Add folder' });
  const box = (await add.boundingBox())!;
  expect(box.height).toBeLessThan(60); // one line, not "Add / folder"
  await add.click();
  await expect(p.locator('.folder-item')).toHaveCount(2);
  await p.locator('.folder-item').nth(1).getByRole('button', { name: /Choose chats/ }).click();
  await p.getByTestId('folder-groups').check();
  await p.locator('.folder-picker').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(p.locator('.folder-picker')).toHaveCount(0);
  // move "All" behind "Groups"
  await p.getByTestId('folder-all').getByRole('button', { name: 'Move down' }).click();
  await expect(p.locator('.folder-item').last()).toHaveAttribute('data-testid', 'folder-all'); // the move is applied (and persisted) before we leave the screen
  await p.goto('/');
  await expect(p.locator('.folder-tab bdi')).toHaveText(['Groups', 'All']);
  await p.locator('.folder-tab[role="tab"]', { hasText: 'Groups' }).click();
  await expect.poll(async () => (await rowTitles(p).allTextContents()).map((t) => t.trim())).toEqual(['Team']);
  await expect(row(p, 'Bob')).toHaveCount(0);
  await p.locator('.folder-tab', { hasText: 'All' }).click();
  await expect(row(p, 'Bob')).toBeVisible();
  await p.reload();
  await expect(p.locator('.folder-tab bdi')).toHaveText(['Groups', 'All']);
});
