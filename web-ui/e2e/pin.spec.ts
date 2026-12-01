import type { Page } from '@playwright/test';
import { bubbles, expect, newUser, openSettingsFromMenu, pair, send, test } from './fixtures';

const tap = async (p: Page, digits: string) => {
  for (const d of digits) await p.locator('.pinpad').getByRole('button', { name: d, exact: true }).click();
};

/** Settings > Set PIN, twice, and wait for the lock controls. */
async function setPin(p: Page, pin: string): Promise<void> {
  await openSettingsFromMenu(p);
  await expect(p.locator('.screen .settings')).toBeVisible();
  await p.locator('.screen').getByRole('button', { name: 'Set PIN' }).click();
  await tap(p, pin);
  await expect(p.getByText('Enter the PIN again')).toBeVisible();
  await tap(p, pin);
  await expect(p.getByRole('button', { name: 'Lock now' })).toBeVisible();
}

test('PIN lock: set in Settings, reload shows the pad, wrong PIN is refused, the right one opens the chat', async ({ browser, stack }) => {
  const { a } = await pair(browser, stack);
  await send(a, 'behind the pin');
  await setPin(a.page, '482915');
  await a.page.reload();
  await expect(a.page.getByText('Enter your PIN')).toBeVisible();
  await expect(a.page.getByLabel('Passphrase')).toHaveCount(0);
  await expect(a.page.locator('.pin-grid')).toHaveAttribute('dir', 'ltr');
  await tap(a.page, '111999');
  await expect(a.page.getByRole('alert')).toHaveText('Wrong PIN');
  await tap(a.page, '482915');
  await a.page.locator('.row').first().click({ timeout: 20_000 });
  await expect(bubbles(a)).toHaveText(['behind the pin']);
  // "Lock now" brings the pad back; physical digit keys work too
  await openSettingsFromMenu(a.page);
  await a.page.getByRole('button', { name: 'Lock now' }).click();
  await expect(a.page.getByText('Enter your PIN')).toBeVisible();
  await expect(a.page.locator('.pinpad[data-ready]')).toBeVisible(); // the key listener is attached after the first paint: typing before that is lost
  await a.page.keyboard.type('482915');
  await expect(a.page.getByText('Enter your PIN')).toHaveCount(0, { timeout: 20_000 }); // 1,000,000 PBKDF2 rounds on a loaded machine
});

test('PIN lock: 5 wrong PINs start a countdown that survives a reload and also blocks the right PIN', async ({ browser, stack }) => {
  test.setTimeout(120_000);
  const { a } = await pair(browser, stack);
  await setPin(a.page, '482915');
  await a.page.reload();
  await expect(a.page.getByText('Enter your PIN')).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await tap(a.page, '111999');
    if (i < 4) await expect(a.page.getByRole('alert')).toHaveText('Wrong PIN');
  }
  const wait = a.page.getByRole('status').filter({ hasText: 'Try again in' });
  await expect(wait).toBeVisible();
  await expect(a.page.locator('.pinpad button:not([disabled])')).toHaveCount(0);
  await a.page.reload();
  await expect(wait).toBeVisible(); // the delay comes from the stored counter, not from the page
  await expect(wait).toContainText(/0:(2\d|30)/);
  await expect(a.page.locator('.pinpad button:not([disabled])')).toHaveCount(0);
  // the right PIN is refused while waiting: physical keys do nothing either
  await expect(a.page.locator('.pinpad[data-ready]')).toBeVisible(); // (so that a lost key cannot make this check pass for the wrong reason)
  await a.page.keyboard.type('482915');
  await expect(a.page.getByText('Enter your PIN')).toBeVisible();
});

/** A fresh browser that has seen every other first-run step, but not "Protect this app". */
async function freshUser(browser: Parameters<typeof newUser>[0], stack: Parameters<typeof newUser>[1]) {
  const storageState = { cookies: [], origins: [{ origin: new URL(stack.url).origin, localStorage: [{ name: 'lang', value: 'en' }, { name: 'notif-asked', value: '1' }, { name: 'install-asked', value: '1' }] }] };
  const u = await newUser(browser, stack, 'Alice', { storageState });
  await u.page.goto(`/setup#${stack.setupToken}`);
  await u.page.getByLabel('Your name').fill('Alice');
  await u.page.getByRole('button', { name: 'Start' }).click();
  await expect(u.page.getByRole('heading', { name: 'Protect this app' })).toBeVisible();
  return u;
}

test('onboarding offers the lock once: "Not now" goes on, and it is not asked again', async ({ browser, stack }) => {
  const u = await freshUser(browser, stack);
  await u.page.getByRole('button', { name: 'Not now' }).click();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await u.page.reload();
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await expect(u.page.getByRole('heading', { name: 'Protect this app' })).toHaveCount(0);
});

test('onboarding: Set PIN right after registration, then the next launch asks for it', async ({ browser, stack }) => {
  const u = await freshUser(browser, stack);
  await u.page.getByRole('button', { name: 'Set PIN' }).click();
  await tap(u.page, '482915');
  await expect(u.page.getByText('Enter the PIN again')).toBeVisible();
  await tap(u.page, '482915');
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
  await u.page.reload();
  await expect(u.page.getByText('Enter your PIN')).toBeVisible();
  await tap(u.page, '482915');
  await expect(u.page.getByRole('button', { name: 'New chat' })).toBeVisible();
});
