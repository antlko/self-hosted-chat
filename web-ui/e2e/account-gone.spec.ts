import { type Page } from '@playwright/test';
import { createInvite, expect, joinViaLink, newUser, setupAdmin, test } from './fixtures';

/** The recovery screen is reached after 3 clean "401 invalid_credentials" logins (the websocket backoff spaces them): allow for it. */
const GONE = { timeout: 45_000 };

/**
 * A wiped device is a real first run: after registering, the one-time steps come back, each with its own "Not now"
 * ("Protect this app" everywhere, the notification question where the browser can show notifications, e.g. WebKit). Answer all of them.
 */
async function chatList(page: Page): Promise<void> {
  const notNow = page.getByRole('button', { name: 'Not now' });
  const list = page.getByRole('button', { name: 'New chat' });
  for (let step = 0; step < 4; step++) {
    await expect(notNow.or(list)).toBeVisible({ timeout: 30_000 });
    if (await list.isVisible()) return;
    await notNow.click();
  }
  await expect(list).toBeVisible({ timeout: 30_000 });
}

const english = async (page: Page) => {
  await page.getByRole('button', { name: 'English' }).click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Start' }).click(); // landing page -> invite-link step
};

test('the server was reset ("I deleted the volume"): recovery screen, Start over, first run, register again with the new setup token', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  const oldToken = stack.setupToken;

  await stack.reset(); // new empty database, new setup token, same origin
  expect(stack.setupToken).not.toBe(oldToken);
  await a.page.reload();

  const title = a.page.getByRole('heading', { name: 'Account not found' });
  await expect(title).toBeVisible(GONE);
  await expect(a.page.getByText(/This server no longer has your account\. It may have been reset or removed/)).toBeVisible();
  await expect(a.page.getByRole('button', { name: 'New chat' })).toHaveCount(0);
  await a.page.getByRole('button', { name: 'Start over' }).click();

  await english(a.page); // a wiped device is a real first run: the language comes first
  // no link was opened in this browser: the invite-link field shows; the new setup link is opened by hand
  await expect(a.page.getByRole('textbox', { name: 'Invite link' })).toBeVisible({ timeout: 30_000 });
  await a.page.goto(`/setup#${stack.setupToken}`);
  await a.page.getByLabel('Your name').fill('Alice again');
  await a.page.getByRole('button', { name: 'Start' }).click();
  await chatList(a.page);
  await expect(a.page.getByRole('heading', { name: 'Account not found' })).toHaveCount(0);
});

test('a NEW setup link opened in that browser is not lost: Start over lands on the name step', async ({ browser, stack }) => {
  test.setTimeout(150_000);
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  await stack.reset();
  await a.page.goto(`/setup#${stack.setupToken}`); // the link of the re-created chat, opened in the browser that still has the old identity
  await expect(a.page.getByRole('heading', { name: 'Account not found' })).toBeVisible(GONE);
  await a.page.getByRole('button', { name: 'Start over' }).click(); // no language question any more (detected) and the link skips the landing page
  await expect(a.page.getByLabel('Your name')).toBeVisible({ timeout: 30_000 }); // straight to the name: the link survived the wipe
  await a.page.getByLabel('Your name').fill('Alice again');
  await a.page.getByRole('button', { name: 'Start' }).click();
  await chatList(a.page);
});

test('an account the admin turned off: recovery screen with the "turned off or deleted" sentence, no waiting for 3 attempts', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const a = await newUser(browser, stack, 'Alice');
  const b = await newUser(browser, stack, 'Bob');
  await setupAdmin(a, stack);
  await joinViaLink(b, await createInvite(a));
  await expect(b.page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  stack.sql(`update users set disabled_at = now() where role = 'user'`);
  await b.page.reload();
  await expect(b.page.getByText(/This account was turned off or deleted\. If you did not expect this/)).toBeVisible(GONE);
  await b.page.getByRole('button', { name: 'Start over' }).click();
  await english(b.page);
  await expect(b.page.getByRole('textbox', { name: 'Invite link' })).toBeVisible({ timeout: 30_000 });
});

test('a brief outage is not "account gone": the app recovers by itself and never shows the screen', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const a = await newUser(browser, stack, 'Alice');
  await setupAdmin(a, stack);
  a.net.off();
  await a.page.reload();
  await expect(a.page.getByRole('button', { name: 'New chat' })).toBeVisible({ timeout: 30_000 });
  // several failed attempts while offline (network errors never count): wait until the app has really tried and failed more than 3 times
  const failed: string[] = [];
  a.page.on('request', (r) => r.url().includes('/api/') && failed.push(r.url())); // every request is aborted by the switch
  await a.page.evaluate(() => dispatchEvent(new Event('online'))); // skips the backoff wait: an immediate attempt
  await expect.poll(() => failed.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  await expect(a.page.getByRole('heading', { name: 'Account not found' })).toHaveCount(0);
  a.net.on();
  await a.page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(a.page.getByRole('heading', { name: 'Account not found' })).toHaveCount(0);
});
