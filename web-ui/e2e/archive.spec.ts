import { type Page } from '@playwright/test';
import { expect, pair, send, test, type User } from './fixtures';

const menuBtn = (p: Page) => p.getByRole('button', { name: 'Open menu' });
const drawer = (p: Page) => p.getByRole('dialog', { name: 'Menu' });
const archiveItem = (p: Page) => drawer(p).getByRole('button', { name: /Archive/ });
const mainRows = (p: Page) => p.locator('.chatlist .row');

async function openDrawer(p: Page): Promise<void> {
  await menuBtn(p).click();
  await expect(drawer(p)).toBeVisible();
}
async function closeDrawer(p: Page): Promise<void> {
  await p.keyboard.press('Escape');
  await expect(drawer(p)).toHaveCount(0);
}
async function openArchive(p: Page): Promise<void> {
  await openDrawer(p);
  await archiveItem(p).click();
  await expect(p.getByRole('heading', { name: 'Archive' })).toBeVisible();
}
const archiveRows = (p: Page) => p.locator('.screen-body .row');

/** A leaves through the info screen (the discoverable path). */
async function leaveViaInfo(a: User): Promise<void> {
  await a.page.locator('.who').click();
  await a.page.getByRole('button', { name: 'Leave chat' }).click();
  await a.page.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(a.page).toHaveURL(/\/$/);
}

test('leave -> the closed chat is only in the Archive -> delete it from the banner -> gone after reload', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'hello Bob');
  await expect(b.page.locator('.msg .text', { hasText: 'hello Bob' })).toBeVisible({ timeout: 20_000 });
  await leaveViaInfo(a);

  // not in the main list any more, but in the Archive (drawer item with the count)
  await expect(mainRows(a.page)).toHaveCount(0);
  await openDrawer(a.page);
  await expect(archiveItem(a.page)).toContainText('1');
  await archiveItem(a.page).click();
  await expect(archiveRows(a.page)).toHaveCount(1);
  await archiveRows(a.page).first().click();

  // the closed chat is read-only, its history is there, and the banner has a visible "Delete chat"
  await expect(a.page.locator('.msg .text', { hasText: 'hello Bob' })).toBeVisible();
  const banner = a.page.locator('.banner.closed');
  await expect(banner).toContainText('You left this chat');
  await banner.getByRole('button', { name: 'Delete chat' }).click();
  const dlg = a.page.getByRole('dialog', { name: 'Delete this chat?' });
  await expect(dlg).toContainText('Its messages will be removed from this device. This cannot be undone.');
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dlg).toHaveCount(0);

  // back on the list, chat gone, no Archive item
  await expect(a.page).toHaveURL(/\/$/);
  await expect(mainRows(a.page)).toHaveCount(0);
  await openDrawer(a.page);
  await expect(drawer(a.page).getByRole('button', { name: /Archive/ })).toHaveCount(0);
  await closeDrawer(a.page);

  // B keeps writing; after a reload A still has nothing
  await send(b, 'are you there?');
  await a.page.reload();
  await expect(a.page.getByRole('button', { name: 'New chat' }).first()).toBeVisible();
  await expect(mainRows(a.page)).toHaveCount(0);
  await openDrawer(a.page);
  await expect(drawer(a.page).getByRole('button', { name: /Archive/ })).toHaveCount(0);
});

test('archive an active chat from the row menu: it leaves the list, sits in the Archive, and returns when the other person writes', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(b, 'first');
  await expect(a.page.locator('.msg .text', { hasText: 'first' })).toBeVisible({ timeout: 20_000 });

  await mainRows(a.page).first().click({ button: 'right' });
  const menu = a.page.getByRole('menu', { name: 'Chat actions' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Pin to top', 'Archive', 'Delete chat']);
  await menu.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(a.page).toHaveURL(/\/$/); // the open chat is left (replace)
  await expect(mainRows(a.page)).toHaveCount(0);

  await openArchive(a.page);
  await expect(archiveRows(a.page)).toHaveCount(1);
  await expect(archiveRows(a.page).first()).toContainText('Bob');
  // an archived ACTIVE chat opens normally
  await archiveRows(a.page).first().click();
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.goto('/');
  await expect(mainRows(a.page)).toHaveCount(0);

  // B writes: the chat is back in the main list with its unread badge, the Archive item is gone
  await send(b, 'second');
  await expect(mainRows(a.page)).toHaveCount(1, { timeout: 20_000 });
  await expect(mainRows(a.page).first()).toContainText('second');
  await openDrawer(a.page);
  await expect(drawer(a.page).getByRole('button', { name: /Archive/ })).toHaveCount(0);
});

test('delete from the archive list: Leave and delete, the other person sees the member leave, nothing comes back', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a, b } = await pair(browser, stack);
  await send(a, 'bye soon');
  await expect(b.page.locator('.msg .text', { hasText: 'bye soon' })).toBeVisible({ timeout: 20_000 });
  await mainRows(a.page).first().click({ button: 'right' });
  await a.page.getByRole('menuitem', { name: 'Archive' }).click();
  await openArchive(a.page);

  await archiveRows(a.page).first().click({ button: 'right' });
  await expect(a.page.getByRole('menu', { name: 'Chat actions' }).getByRole('menuitem')).toHaveText(['Move to chats', 'Delete chat']);
  await a.page.getByRole('menuitem', { name: 'Delete chat' }).click();
  const dlg = a.page.getByRole('dialog', { name: 'Leave and delete this chat?' });
  await expect(dlg).toContainText('You will leave the chat and its messages will be removed from this device. This cannot be undone.');
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dlg.getByRole('button', { name: 'Leave and delete' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(archiveRows(a.page)).toHaveCount(0);
  await expect(a.page.getByText('Nothing here. Chats you archive or leave are kept here.')).toBeVisible();

  // B sees A leave and writes on; A's list stays empty after a reload
  await expect(b.page.locator('.who-status')).toContainText('Waiting for someone to join', { timeout: 20_000 });
  await send(b, 'still there?');
  await a.page.goto('/');
  await expect(a.page.getByRole('button', { name: 'New chat' }).first()).toBeVisible();
  await expect(mainRows(a.page)).toHaveCount(0);
  await openDrawer(a.page);
  await expect(drawer(a.page).getByRole('button', { name: /Archive/ })).toHaveCount(0);
});
