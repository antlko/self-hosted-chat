import { createInvite, expect, newUser, pair, setupAdmin, settled, test } from './fixtures';

test('drawer: hamburger opens the side menu, Settings opens from it, presence can be switched off and stays off', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  const p = a.page;
  await expect(p.getByRole('button', { name: 'Settings' })).toHaveCount(0); // the old header icon is gone

  await p.getByRole('button', { name: 'Open menu' }).click();
  const menu = p.getByRole('dialog', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await expect(menu.getByText('Alice')).toBeVisible();
  await expect(menu.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(menu.getByRole('switch', { name: 'Night mode' })).toHaveAttribute('aria-checked', 'false');

  // Escape closes it and focus returns to the hamburger
  await p.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(p.getByRole('button', { name: 'Open menu' })).toBeFocused();
  // Back closes it too, without leaving the page
  await p.getByRole('button', { name: 'Open menu' }).click();
  await expect(menu).toBeVisible();
  await p.goBack();
  await expect(menu).toHaveCount(0);
  await expect(p).toHaveURL(/\/$/);

  // Night mode uses the theme setting
  await p.getByRole('button', { name: 'Open menu' }).click();
  await menu.getByRole('switch', { name: 'Night mode' }).click();
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(menu.getByRole('switch', { name: 'Night mode' })).toHaveAttribute('aria-checked', 'true');
  await menu.getByRole('switch', { name: 'Night mode' }).click();
  await expect(p.locator('html')).toHaveAttribute('data-theme', 'light');

  // Settings from the menu; the toggle is on by default and persists on the server
  await menu.getByRole('button', { name: 'Settings' }).click();
  await expect(p).toHaveURL(/\/settings$/);
  await expect(menu).toHaveCount(0);
  const toggle = p.getByRole('switch', { name: 'Show when I was online' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.locator('xpath=ancestor::*[.//button[contains(@class,"hint-btn")]][1]').locator('.hint-btn').first().hover();
  await expect(p.getByText('If you turn this off, you will not see when others were online either.')).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await settled(p);
  await p.reload();
  await expect(p.getByRole('switch', { name: 'Show when I was online' })).toHaveAttribute('aria-checked', 'false');
});

test('drawer fits a 320 px wide screen', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice', { viewport: { width: 320, height: 640 } });
  await setupAdmin(a, stack);
  await a.page.getByRole('button', { name: 'Open menu' }).click();
  const panel = a.page.locator('.drawer-panel');
  await expect(panel).toBeVisible();
  await settled(a.page); // the slide-in has finished
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
  expect(await a.page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
  await a.page.locator('.drawer-scrim').click({ position: { x: 300, y: 300 } });
  await expect(a.page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0);
});

test('drawer on a wide screen: a click on the main pane (outside the sidebar) closes it, and so does Escape without focus in the menu', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice', { viewport: { width: 1280, height: 800 } });
  await setupAdmin(a, stack);
  const p = a.page;
  const menu = p.getByRole('dialog', { name: 'Menu' });
  await p.getByRole('button', { name: 'Open menu' }).click();
  await expect(menu).toBeVisible();
  await settled(p);
  const scrim = (await p.locator('.drawer-scrim').boundingBox())!;
  expect(scrim.width).toBeGreaterThanOrEqual(1270); // covers the main pane too, not only the sidebar column
  await p.mouse.click(900, 400);
  await expect(menu).toHaveCount(0);
  await expect(p.getByRole('button', { name: 'Open menu' })).toBeFocused();
  await expect(p).toHaveURL(/\/$/);
  // Escape while the focus is elsewhere
  await p.getByRole('button', { name: 'Open menu' }).click();
  await expect(menu).toBeVisible();
  await settled(p);
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // a click inside the panel still does not close it
  await p.getByRole('button', { name: 'Open menu' }).click();
  await settled(p);
  await p.locator('.drawer-panel').click({ position: { x: 200, y: 600 } });
  await expect(menu).toBeVisible();
});

test('presence: the peer sees "online" in the header, "last seen" after leaving, and nothing once presence is switched off', async ({ browser, stack }) => {
  const { a, b } = await pair(browser, stack);
  const status = (u: typeof a) => u.page.locator('.chat-bar .who-status');
  await expect(status(a)).toHaveText('online', { timeout: 20_000 });
  await expect(status(b)).toHaveText('online', { timeout: 20_000 });

  // B switches presence off: A shows nothing about B any more
  await b.page.getByRole('button', { name: 'Open menu' }).click();
  await b.page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Settings' }).click();
  await b.page.getByRole('switch', { name: 'Show when I was online' }).click();
  await expect(b.page.getByRole('switch', { name: 'Show when I was online' })).toHaveAttribute('aria-checked', 'false');
  await expect(status(a)).toHaveText('', { timeout: 20_000 });
  // ... and B learns nothing about A
  await b.page.goBack();
  await expect(status(b)).toHaveText('');

  // B switches it on again and leaves: A sees "last seen today at HH:MM"
  await b.page.getByRole('button', { name: 'Open menu' }).click();
  await b.page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Settings' }).click();
  await b.page.getByRole('switch', { name: 'Show when I was online' }).click();
  await expect(status(a)).toHaveText('online', { timeout: 20_000 });
  await b.ctx.close();
  await expect(status(a)).toHaveText(/^last seen today at \d{1,2}:\d{2}/, { timeout: 30_000 });
});

test('active invite links: listed in Settings, Delete (with confirmation) removes it and the link stops working', async ({ browser, stack }) => {
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  const link = await createInvite(a);
  const p = a.page;
  await p.goBack();
  await p.getByRole('button', { name: 'Open menu' }).click();
  await p.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Settings' }).click();
  const heading = p.getByRole('heading', { name: 'Active invite links' });
  await expect(heading).toBeVisible();
  const row = p.locator('.link-list').getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('valid until');
  await expect(row).toContainText('used 0 of 1');
  await expect(row.getByRole('button', { name: 'Copy' })).toBeVisible();

  // Cancel changes nothing
  await row.getByRole('button', { name: 'Delete' }).click();
  const dlg = p.getByRole('dialog', { name: 'Delete this link?' });
  await expect(dlg.getByText('People who have not used it yet will not be able to join with it.')).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(row).toHaveCount(1);

  // Delete: row and section go away; a fresh browser cannot use the link any more
  await row.getByRole('button', { name: 'Delete' }).click();
  await dlg.getByRole('button', { name: 'Delete' }).click();
  await expect(heading).toHaveCount(0);
  const fresh = await newUser(browser, stack, 'Mallory');
  const url = new URL(link);
  await fresh.page.goto(`${url.pathname}${url.hash}`);
  await expect(fresh.page.getByText('This invite is expired or already used')).toBeVisible();
  // the stored link is gone from the device too
  expect(await p.evaluate(() => new Promise<number>((resolve) => {
    const req = indexedDB.open('chat');
    req.onsuccess = () => {
      const db = req.result;
      const get = db.transaction('secrets').objectStore('secrets').getAllKeys();
      get.onsuccess = () => resolve((get.result as string[]).filter((k) => k.startsWith('link:')).length);
    };
  }))).toBe(0);
});
