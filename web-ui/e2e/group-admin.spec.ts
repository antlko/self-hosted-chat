import { type Page } from '@playwright/test';
import { createInvite, expect, joinViaLink, newUser, send, setupAdmin, test, type User } from './fixtures';

/** A 640x480 JPEG drawn in the page (not square: the editor crops it). */
async function makePhoto(p: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const b64 = await p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 480;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 640, 480);
    grad.addColorStop(0, '#2a2');
    grad.addColorStop(1, '#a2e');
    g.fillStyle = grad;
    g.fillRect(0, 0, 640, 480);
    const blob: Blob = await new Promise((r) => c.toBlob((x) => r(x!), 'image/jpeg', 0.9));
    let s = '';
    for (const x of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(x);
    return btoa(s);
  });
  return { name: 'group.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
}

/** Alice creates the group "Team" (she is its admin), Bob joins through her link; both end in the open chat. */
async function groupOf(browser: Parameters<Parameters<typeof test>[2]>[0]['browser'], stack: Parameters<Parameters<typeof test>[2]>[0]['stack']): Promise<{ a: User; b: User }> {
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  const link = await createInvite(a, 'group', 'Team');
  await joinViaLink(b, link);
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(a, 'welcome');
  await expect(b.page.locator('.msg .text', { hasText: 'welcome' })).toBeVisible({ timeout: 20_000 });
  return { a, b };
}

const openInfo = (u: User) => u.page.locator('.who').click();

test('an admin sets the group photo: the other member sees it in the header, the line and the list; a member has no control; removing it clears it', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const { a, b } = await groupOf(browser, stack);
  await openInfo(a);
  await a.page.getByTestId('group-photo-tile').click(); // the Photo tile opens a sheet: Add / Change, Colour photo, Remove
  const [chooser] = await Promise.all([a.page.waitForEvent('filechooser'), a.page.getByTestId('group-photo-change').click()]);
  await chooser.setFiles(await makePhoto(a.page));
  const editor = a.page.getByRole('dialog', { name: 'Group photo' });
  await expect(editor.locator('canvas')).toBeVisible();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(editor).toHaveCount(0);
  await expect(a.page.locator('.info-head img.avatar-img')).toBeVisible();
  await a.page.getByTestId('group-photo-tile').click();
  await expect(a.page.getByTestId('group-photo-change')).toHaveText('Change group photo');
  await a.page.keyboard.press('Escape');
  await expect(a.page.getByTestId('group-photo-change')).toHaveCount(0);

  // Bob: the service line, the chat header and (after leaving the chat) the list row
  await expect(b.page.getByTestId('gphoto-line')).toHaveText('Alice changed the group photo', { timeout: 20_000 });
  await expect(b.page.locator('.chat-bar .who img.avatar-img')).toBeVisible();
  const src = await b.page.locator('.chat-bar .who img.avatar-img').getAttribute('src');
  expect(src).toMatch(/^data:image\/jpeg;base64,/);
  await openInfo(b);
  await expect(b.page.locator('.info-head img.avatar-img')).toBeVisible();
  await expect(b.page.getByTestId('group-photo-tile')).toHaveCount(0); // a plain member cannot change it
  await expect(b.page.getByTestId('group-photo-input')).toHaveCount(0);
  await b.page.goto('/');
  await expect(b.page.locator('.chatlist .row', { hasText: 'Team' }).locator('img.avatar-img')).toBeVisible({ timeout: 20_000 });
  await expect(b.page.locator('.chatlist .row', { hasText: 'Team' })).toContainText('Group photo changed');

  // Remove: Bob's avatar returns to initials
  await a.page.getByTestId('group-photo-tile').click();
  await a.page.getByTestId('group-photo-remove').click();
  await expect(a.page.locator('.info-head img.avatar-img')).toHaveCount(0);
  await expect(b.page.locator('.chatlist .row', { hasText: 'Team' }).locator('img.avatar-img')).toHaveCount(0, { timeout: 20_000 });
});

test('an admin promotes a member: the member then sees the admin-only controls, and can demote the first admin back', async ({ browser, stack }) => {
  test.setTimeout(180_000);
  const { a, b } = await groupOf(browser, stack);
  await openInfo(b);
  await expect(b.page.locator('.member', { hasText: 'Alice' }).locator('.tag')).toHaveText('Admin');
  await expect(b.page.getByTestId('group-photo-tile')).toHaveCount(0);
  await expect(b.page.getByTestId('role-btn')).toHaveCount(0);
  await expect(b.page.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);

  await openInfo(a);
  const bobRow = a.page.locator('.member', { hasText: 'Bob' });
  await expect(bobRow.locator('.tag')).toHaveCount(0);
  await bobRow.getByTestId('role-btn').click();
  await bobRow.getByTestId('role-confirm').click();
  await expect(bobRow.locator('.tag')).toHaveText('Admin', { timeout: 20_000 });
  await expect(bobRow.getByTestId('role-btn')).toHaveText('Remove admin');

  // Bob's open info screen updates by itself: tag on his own row, photo control, Make/Remove controls
  await expect(b.page.locator('.member', { hasText: 'You' }).locator('.tag')).toHaveText('Admin', { timeout: 20_000 });
  await b.page.getByTestId('group-photo-tile').click();
  await expect(b.page.getByTestId('group-photo-change')).toHaveText('Add group photo');
  const aliceRow = b.page.locator('.member', { hasText: 'Alice' });
  await expect(aliceRow.getByTestId('role-btn')).toHaveText('Remove admin');
  await expect(aliceRow.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();

  // the new admin's photo change is honoured by Alice
  const [chooser] = await Promise.all([b.page.waitForEvent('filechooser'), b.page.getByTestId('group-photo-change').click()]);
  await chooser.setFiles(await makePhoto(b.page));
  const editor = b.page.getByRole('dialog', { name: 'Group photo' });
  await expect(editor.locator('canvas')).toBeVisible();
  await editor.getByRole('button', { name: 'Save' }).click();
  await expect(a.page.locator('.info-head img.avatar-img')).toBeVisible({ timeout: 20_000 });

  // Bob demotes Alice: she loses the controls
  await aliceRow.getByTestId('role-btn').click();
  await aliceRow.getByTestId('role-confirm').click();
  await expect(aliceRow.locator('.tag')).toHaveCount(0, { timeout: 20_000 });
  await expect(a.page.getByTestId('group-photo-tile')).toHaveCount(0, { timeout: 20_000 });
  await expect(a.page.getByTestId('role-btn')).toHaveCount(0);
});
