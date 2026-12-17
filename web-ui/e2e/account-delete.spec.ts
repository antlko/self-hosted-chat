import type { Page } from '@playwright/test';
import { type User, createInvite, openSettingsFromMenu, expect, joinViaLink, newUser, pair, send, setupAdmin, test } from './fixtures';

const openSettings = async (p: Page) => {
  await openSettingsFromMenu(p);
  await expect(p.locator('.screen .settings')).toBeVisible();
};
const sid = async (u: User) => {
  const c = (await u.ctx.cookies()).find((x) => x.name === 'sid');
  return `${c!.name}=${c!.value}`;
};
const status = (url: string, path: string, cookie: string, method = 'GET') => fetch(`${url}${path}`, { method, headers: { Cookie: cookie, Origin: url } }).then((r) => r.status);
const firstRun = async (p: Page, online = true) => {
  await p.getByRole('button', { name: 'English' }).click({ timeout: 30_000 });
  if (!online) {
    // offline the landing page cannot ask the server how to register: it stays put and says so
    await p.getByRole('button', { name: 'Start' }).click();
    await expect(p.getByRole('alert')).toHaveText('No connection');
    return;
  }
  await p.getByRole('button', { name: 'Start' }).click(); // landing page -> invite-link step
  await expect(p.getByRole('textbox', { name: 'Invite link' })).toBeVisible({ timeout: 30_000 });
  await expect(p.getByRole('button', { name: 'New chat' })).toHaveCount(0);
};

test('Settings > Delete account: the app returns to first run, the peer sees the member leave, the old session is dead', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  await joinViaLink(b, await createInvite(a, 'group', 'Team'));
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await a.page.getByRole('button', { name: 'Done' }).click();
  await send(a, 'hello team');
  await expect(b.page.locator('.msg .text', { hasText: 'hello team' })).toBeVisible();
  await expect(b.page.getByText('2 members')).toBeVisible();
  stack.sql(`update users set role = 'admin'`); // a second server admin: the last one cannot be deleted
  const old = await sid(a);
  expect(await status(stack.url, '/api/me', old)).toBe(200);

  await openSettings(a.page);
  await a.page.getByRole('button', { name: 'Delete account' }).click();
  const dialog = a.page.getByRole('dialog', { name: 'Delete account' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete my account' }).click();
  await firstRun(a.page);
  await expect(a.page.getByText('could not be removed from the server')).toHaveCount(0); // the server really deleted it

  await expect(b.page.getByText('1 member', { exact: true })).toBeVisible({ timeout: 20_000 }); // Alice left the group: Bob is alone in it now (a group with a message shows no "waiting" line any more)
  expect(await status(stack.url, '/api/me', old)).toBe(401);
  // the old cookie cannot come back to life: the account is disabled and deleted on the server
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('1');
  // the admin API of the remaining admin lists it as deleted (the "Deleted" label itself is covered by the Admin unit test)
  const list = (await (await fetch(`${stack.url}/api/admin/users`, { headers: { Cookie: await sid(b) } })).json()) as { users: { deletedAt?: string | null }[] };
  expect(list.users.filter((u) => u.deletedAt)).toHaveLength(1);
});

test('the last admin cannot delete the account: the app explains and keeps everything', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await openSettings(a.page);
  await a.page.getByRole('button', { name: 'Delete account' }).click();
  await a.page.getByRole('dialog', { name: 'Delete account' }).getByRole('button', { name: 'Delete my account' }).click();
  await expect(a.page.getByRole('alert')).toContainText('last admin', { timeout: 15_000 });
  await expect(a.page.getByRole('button', { name: 'Delete my account' })).toBeEnabled();
  await a.page.getByRole('button', { name: 'Cancel' }).click();
  await a.page.reload();
  await expect(a.page.getByRole('button', { name: 'New chat' })).toBeVisible({ timeout: 30_000 }); // still registered
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('0');
});

/** Enables the app lock in Settings and reloads: the lock screen is up. */
async function lockedUser(u: User): Promise<void> {
  await openSettings(u.page);
  await u.page.locator('.screen').getByRole('button', { name: 'Set passphrase' }).click();
  await u.page.getByPlaceholder('New passphrase').fill('correct horse');
  await u.page.getByRole('button', { name: 'Save' }).click();
  await expect(u.page.getByRole('button', { name: 'Lock now' })).toBeVisible();
  await u.page.reload();
  await expect(u.page.getByLabel('Passphrase')).toBeVisible();
}

test('lock screen: Forgot passphrase -> Cancel returns; Sign out and start over -> first run, server account untouched', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await lockedUser(a);
  const old = await sid(a);
  await a.page.getByRole('button', { name: 'Forgot passphrase?' }).click();
  const dlg = a.page.getByRole('dialog');
  await expect(dlg).toContainText('cannot be recovered');
  await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(a.page.getByLabel('Passphrase')).toBeVisible();
  await a.page.getByRole('button', { name: 'Forgot passphrase?' }).click();
  await a.page.getByRole('button', { name: 'Sign out and start over' }).click();
  await firstRun(a.page);
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('0');
  expect(await status(stack.url, '/api/me', old)).toBe(401); // the session was revoked by the logout
});

test('lock screen: Delete my account works while locked (session cookie only) and ends in first run', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a, b } = await pair(browser, stack);
  stack.sql(`update users set role = 'admin'`);
  await lockedUser(b);
  await b.page.getByRole('button', { name: 'Forgot passphrase?' }).click();
  await b.page.getByRole('button', { name: 'Delete my account' }).click();
  await firstRun(b.page);
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('1');
  await expect(a.page.getByRole('textbox', { name: 'Message' })).toBeVisible(); // the other side is unaffected
});

test('lock screen, server unreachable: nothing is erased; retry works once the server is back; "Sign out anyway" erases and says the account was not removed', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  // serviceWorkers: 'block': in WebKit requests that pass through the page's service worker bypass Playwright's network routes, so the outage would not apply
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { serviceWorkers: 'block' });
  stack.sql(`update users set role = 'admin'`); // not the last admin: a retry may really delete
  await lockedUser(a);
  a.net.off();
  await a.page.getByRole('button', { name: 'Forgot passphrase?' }).click();
  await a.page.getByRole('button', { name: 'Delete my account' }).click();
  await expect(a.page.getByRole('alert')).toContainText('Cannot reach the server', { timeout: 15_000 });
  await expect(a.page.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('0');
  await expect(a.page.getByRole('dialog')).toBeVisible(); // still on the lock screen, still registered
  // the server is reachable again: the same button now works
  a.net.on();
  await a.page.getByRole('button', { name: 'Delete my account' }).click();
  await firstRun(a.page);
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('1');
});

test('lock screen, server unreachable: "Sign out anyway" erases the device, keeps the server account and says so', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const { a } = await pair(browser, stack, 'Alice', 'Bob', { serviceWorkers: 'block' });
  await lockedUser(a);
  a.net.off();
  await a.page.getByRole('button', { name: 'Forgot passphrase?' }).click();
  await a.page.getByRole('button', { name: 'Delete my account' }).click();
  await a.page.getByRole('button', { name: 'Sign out anyway' }).click({ timeout: 15_000 });
  await firstRun(a.page, false);
  await expect(a.page.getByText('could not be removed from the server')).toBeVisible();
  expect(stack.sql(`select count(*) from users where deleted_at is not null`)).toBe('0');
});
