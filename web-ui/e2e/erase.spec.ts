import type { Page, Route } from '@playwright/test';
import { type User, expect, pair, send, test } from './fixtures';

async function jpeg(u: User): Promise<Buffer> {
  const b64 = await u.page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const g = c.getContext('2d')!;
    g.fillStyle = '#c33';
    g.fillRect(0, 0, 320, 240);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.8));
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  });
  return Buffer.from(b64, 'base64');
}

/** Everything the origin keeps, as seen by the page. */
const storage = (p: Page) =>
  p.evaluate(async () => ({
    dbs: ((await indexedDB.databases?.()) ?? []).map((d) => d.name),
    caches: await caches.keys(),
    ls: localStorage.length,
    ss: sessionStorage.length,
    sw: (await navigator.serviceWorker.getRegistrations()).length,
    title: document.title,
  }));

/** The first-run language picker (erase wipes the saved language too): pick English and carry on. */
async function firstRunLanguage(page: import('@playwright/test').Page): Promise<void> {
  await page.getByRole('button', { name: 'English' }).click({ timeout: 30_000 }); // the language switch on the landing page (the language itself is detected)
  await page.getByRole('button', { name: 'Start' }).click(); // landing page -> the invite-link step (default registration mode)
}

test('Sign out of this device (erase): nothing is left in the browser, the first-run screen shows, the old session is dead', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await send(a, 'secret words for the index');
  await a.page.getByRole('button', { name: 'Attach' }).click();
  const chooser = a.page.waitForEvent('filechooser');
  await a.page.getByRole('menuitem', { name: 'Photo' }).click();
  await (await chooser).setFiles([{ name: 'p.jpg', mimeType: 'image/jpeg', buffer: await jpeg(a) }]);
  await expect(a.page.locator('.pv-img')).toBeVisible({ timeout: 30_000 });
  await a.page.getByRole('button', { name: 'Send' }).click();
  await expect(a.page.locator('.pb').first()).toBeVisible({ timeout: 30_000 });
  // the search index database exists (it opens ~1 s after the app is ready) and the app wrote its usual state
  await expect.poll(async () => (await storage(a.page)).dbs, { timeout: 20_000 }).toEqual(expect.arrayContaining(['chat', 'chat-search']));
  const before = await storage(a.page);
  expect(before.ls + before.dbs.length).toBeGreaterThan(0);
  const cookies = (await a.ctx.cookies()).filter((c) => c.name === 'sid');
  expect(cookies).toHaveLength(1);
  const old = `${cookies[0]!.name}=${cookies[0]!.value}`;
  const me = (cookie: string) => fetch(`${stack.url}/api/me`, { headers: { Cookie: cookie } }).then((r) => r.status);
  expect(await me(old)).toBe(200);

  // hold the final navigation to '/' so the wiped page can be inspected before the app boots again
  let held: Route | undefined;
  let erasing = false;
  await a.ctx.route(
    (url) => url.pathname === '/',
    (route) => {
      if (erasing && route.request().isNavigationRequest()) held = route;
      else void route.continue();
    },
  );
  erasing = true;
  await a.page.goto('/settings');
  await a.page.getByRole('button', { name: 'Sign out of this device' }).click();
  const dialog = a.page.getByRole('dialog', { name: 'Sign out of this device' });
  await expect(dialog.getByText('Everything on this device will be removed. Your account stays on the server.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  // no recovery code was ever made: the dialog warns, offers to create one, and erasing stays one confirm away
  await expect(dialog.getByText('Without a recovery code you will not be able to enter this account again.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Create recovery code' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Erase anyway' }).click();
  await expect.poll(() => held, { timeout: 30_000 }).toBeDefined();

  // inspect from a second page of the same origin: the first one is busy with the held navigation
  const probe = await a.ctx.newPage();
  await probe.goto('/manifest.webmanifest');
  expect(await storage(probe)).toEqual({ dbs: [], caches: [], ls: 0, ss: 0, sw: 0, title: expect.any(String) });
  expect(await me(old)).toBe(401);

  // the app restarts as a first run
  erasing = false;
  await held!.continue();
  await firstRunLanguage(a.page); // a wiped device is a real first run: the language choice comes first
  await expect(a.page.getByRole('textbox', { name: 'Invite link' })).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByRole('button', { name: 'New chat' })).toHaveCount(0);
  expect(await me(old)).toBe(401);
});

test('an interrupted erase is finished before anything is shown on the next launch', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await send(a, 'left over');
  await a.page.evaluate(() => localStorage.setItem('wipe-pending', '1'));
  await a.page.reload();
  await firstRunLanguage(a.page); // a wiped device is a real first run: the language choice comes first
  await expect(a.page.getByRole('textbox', { name: 'Invite link' })).toBeVisible({ timeout: 30_000 });
  await expect(a.page.getByText('left over')).toHaveCount(0);
  expect(await a.page.evaluate(() => localStorage.getItem('wipe-pending'))).toBeNull();
});
